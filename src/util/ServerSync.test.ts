import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import type * as ServerSyncModule from "./ServerSync";

// Server sync is opt-in at build time; enable it for the sync tests below.
// The disabled-by-default behavior is covered in its own describe block.
let disableServerSync: typeof ServerSyncModule.disableServerSync;
let getSyncUserId: typeof ServerSyncModule.getSyncUserId;
let HttpBoxApi: typeof ServerSyncModule.HttpBoxApi;
let isSyncedKvKey: typeof ServerSyncModule.isSyncedKvKey;
let resetKvSyncForTest: typeof ServerSyncModule.resetKvSyncForTest;
let setSyncUserId: typeof ServerSyncModule.setSyncUserId;
let syncBoxMirror: typeof ServerSyncModule.syncBoxMirror;
let syncTimelineKv: typeof ServerSyncModule.syncTimelineKv;
let waitForBoxMirror: typeof ServerSyncModule.waitForBoxMirror;

beforeAll(async () => {
	vi.stubEnv("VITE_SERVER_SYNC", "1");
	vi.resetModules();
	const mod = await import("./ServerSync.js");
	expect(mod.SERVER_SYNC_ENABLED).toBe(true);
	localStorage.setItem("PstSyncEnabled", "1");
	disableServerSync = mod.disableServerSync;
	getSyncUserId = mod.getSyncUserId;
	HttpBoxApi = mod.HttpBoxApi;
	isSyncedKvKey = mod.isSyncedKvKey;
	resetKvSyncForTest = mod.resetKvSyncForTest;
	setSyncUserId = mod.setSyncUserId;
	syncBoxMirror = mod.syncBoxMirror;
	syncTimelineKv = mod.syncTimelineKv;
	waitForBoxMirror = mod.waitForBoxMirror;
});

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
		ok: true,
		status: 200,
		json: async () => handler(url, init),
	}));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

afterEach(() => {
	// フック・リスナー・保留中タイマーを完全に復元してテスト間の独立性を保つ
	resetKvSyncForTest();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	localStorage.clear();
});

beforeEach(() => {
	// Opt this device in; the not-opted-in case is covered separately.
	localStorage.setItem("PstSyncEnabled", "1");
});

describe("getSyncUserId", () => {
	test("defaults to 1 and reads stored selection", () => {
		expect(getSyncUserId()).toBe(1);
		localStorage.setItem("PstSyncUser", "2");
		expect(getSyncUserId()).toBe(2);
	});
});

describe("isSyncedKvKey", () => {
	test("matches timeline settings but not the box", () => {
		expect(isSyncedKvKey("PstTeamTimelineTeamSetsV1")).toBe(true);
		expect(isSyncedKvKey("PstTeamTimelineCookingSettings")).toBe(true);
		expect(isSyncedKvKey("PstPokeBox")).toBe(false);
		expect(isSyncedKvKey("PstSyncUser")).toBe(false);
	});
});

describe("HttpBoxApi", () => {
	test("calls the sync server with the user id", async () => {
		const calls: [string, RequestInit | undefined][] = [];
		mockFetch((url, init) => {
			calls.push([url, init]);
			if (url.includes("/box?")) {
				return { items: [{ id: "a", data: "x" }], needsInit: false };
			}
			return { ids: ["b"] };
		});
		const api = new HttpBoxApi(2);
		expect(await api.getBoxItems()).toEqual({
			items: [{ id: "a", data: "x" }],
			needsInit: false,
		});
		expect(calls[0][0]).toBe("/pokesleep-api/api/box?user=2");
		expect(await api.addBoxItems(["y"])).toEqual(["b"]);
		expect(JSON.parse(String(calls[1][1]?.body))).toEqual({
			user: 2,
			data: ["y"],
		});
	});
});

describe("syncBoxMirror", () => {
	test("uploads local box when server is uninitialized", async () => {
		localStorage.setItem("PstPokeBox", JSON.stringify(["a", "b"]));
		const bodies: unknown[] = [];
		mockFetch((url, init) => {
			if (url.includes("/box?")) {
				return { items: [], needsInit: true };
			}
			bodies.push(JSON.parse(String(init?.body)));
			return { ids: ["1", "2"] };
		});
		await syncBoxMirror(1);
		expect(bodies).toEqual([{ user: 1, data: ["a", "b"] }]);
	});

	test("overwrites local mirror with server box", async () => {
		localStorage.setItem("PstPokeBox", JSON.stringify(["old"]));
		mockFetch(() => ({
			items: [{ id: "1", data: "new" }],
			needsInit: false,
		}));
		await syncBoxMirror(1);
		expect(localStorage.getItem("PstPokeBox")).toBe(JSON.stringify(["new"]));
	});

	test("waitForBoxMirror waits for in-flight syncBoxMirror", async () => {
		let resolveFetch: () => void = () => {};
		const fetchPromise = new Promise<void>((resolve) => {
			resolveFetch = resolve;
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				await fetchPromise;
				return {
					ok: true,
					status: 200,
					json: async () => ({
						items: [{ id: "1", data: "synced" }],
						needsInit: false,
					}),
				};
			}),
		);

		const mirrorPromise = syncBoxMirror(1);
		let waited = false;
		const waitPromise = waitForBoxMirror().then(() => {
			waited = true;
		});
		await Promise.resolve();
		expect(waited).toBe(false);

		resolveFetch();
		await waitPromise;
		await mirrorPromise;
		expect(waited).toBe(true);
		expect(localStorage.getItem("PstPokeBox")).toBe(JSON.stringify(["synced"]));
	});

	test("waitForBoxMirror resolves even if syncBoxMirror fails", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("network down");
			}),
		);
		const mirrorPromise = syncBoxMirror(1);
		await expect(waitForBoxMirror()).resolves.toBeUndefined();
		await mirrorPromise;
		errorSpy.mockRestore();
	});
});

describe("syncTimelineKv", () => {
	test("uploads local settings when server is uninitialized", async () => {
		localStorage.setItem("PstTeamTimelineTeamSetsV1", "sets");
		localStorage.setItem("Unrelated", "keep");
		const bodies: unknown[] = [];
		mockFetch((_url, init) => {
			if (init?.method === "PUT") {
				bodies.push(JSON.parse(String(init.body)));
				return {};
			}
			return { entries: {}, initialized: false };
		});
		await syncTimelineKv(1);
		expect(bodies).toEqual([
			{
				user: 1,
				entries: {
					PstTeamTimelineTeamSetsV1: { value: "sets", baseVersion: 0 },
				},
			},
		]);
	});

	test("server settings overwrite local ones", async () => {
		localStorage.setItem("PstTeamTimelineTeamSetsV1", "old");
		localStorage.setItem("PstTeamTimelineConfig", "stale");
		mockFetch(() => ({
			entries: { PstTeamTimelineTeamSetsV1: "new" },
			initialized: true,
		}));
		await syncTimelineKv(1);
		expect(localStorage.getItem("PstTeamTimelineTeamSetsV1")).toBe("new");
		expect(localStorage.getItem("PstTeamTimelineConfig")).toBeNull();
	});

	test("does not double-patch localStorage when called multiple times", async () => {
		mockFetch(() => ({ entries: {}, initialized: true }));
		await syncTimelineKv(1);
		const patchedSetItem = Storage.prototype.setItem;
		const patchedRemoveItem = Storage.prototype.removeItem;
		await syncTimelineKv(2);
		expect(Storage.prototype.setItem).toBe(patchedSetItem);
		expect(Storage.prototype.removeItem).toBe(patchedRemoveItem);
	});

	test("skips PUT /kv for identical setItem and missing removeItem, pushes on change", async () => {
		vi.useFakeTimers();
		const fetchMock = mockFetch(() => ({
			entries: { PstTeamTimelineTeamSetsV1: "same" },
			initialized: true,
		}));
		await syncTimelineKv(1);
		const getPutCalls = () =>
			fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

		// 同一値の上書き・存在しないキーの削除は送信しない
		localStorage.setItem("PstTeamTimelineTeamSetsV1", "same");
		localStorage.removeItem("PstTeamTimelineMissing");
		vi.advanceTimersByTime(1000);
		expect(getPutCalls()).toHaveLength(0);

		// 値が変わった場合はデバウンス後に送信される
		localStorage.setItem("PstTeamTimelineTeamSetsV1", "changed");
		expect(getPutCalls()).toHaveLength(0);
		vi.advanceTimersByTime(800);
		expect(getPutCalls()).toHaveLength(1);
		expect(JSON.parse(String(getPutCalls()[0][1]?.body))).toEqual({
			user: 1,
			entries: {
				PstTeamTimelineTeamSetsV1: {
					value: "changed",
					baseVersion: 0,
				},
			},
		});
	});

	test("flushes pending KV immediately with keepalive on pagehide", async () => {
		vi.useFakeTimers();
		const fetchMock = mockFetch(() => ({ entries: {}, initialized: true }));
		await syncTimelineKv(1);
		const getPutCalls = () =>
			fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

		localStorage.setItem("PstStrenghParam", "v1");
		expect(getPutCalls()).toHaveLength(0);

		window.dispatchEvent(new Event("pagehide"));
		expect(getPutCalls()).toHaveLength(1);
		expect(getPutCalls()[0][1]?.keepalive).toBe(true);
		expect(JSON.parse(String(getPutCalls()[0][1]?.body))).toEqual({
			user: 1,
			entries: {
				PstStrenghParam: {
					value: "v1",
					baseVersion: 0,
				},
			},
		});

		// デバウンスタイマーが既にキャンセルされていること
		vi.advanceTimersByTime(1000);
		expect(getPutCalls()).toHaveLength(1);
	});

	test("flushes pending KV immediately with keepalive on visibilitychange (hidden)", async () => {
		vi.useFakeTimers();
		const fetchMock = mockFetch(() => ({ entries: {}, initialized: true }));
		await syncTimelineKv(1);
		const getPutCalls = () =>
			fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

		localStorage.setItem("PstStrenghParam", "hidden-v1");
		const originalDescriptor = Object.getOwnPropertyDescriptor(
			document,
			"visibilityState",
		);
		try {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "visible",
			});
			document.dispatchEvent(new Event("visibilitychange"));
			expect(getPutCalls()).toHaveLength(0);

			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "hidden",
			});
			document.dispatchEvent(new Event("visibilitychange"));
			expect(getPutCalls()).toHaveLength(1);
			expect(getPutCalls()[0][1]?.keepalive).toBe(true);
		} finally {
			if (originalDescriptor !== undefined) {
				Object.defineProperty(document, "visibilityState", originalDescriptor);
			} else {
				Reflect.deleteProperty(document, "visibilityState");
			}
		}
	});

	test("flushes pending KV immediately with keepalive on setSyncUserId and disableServerSync", async () => {
		vi.useFakeTimers();
		const fetchMock = mockFetch(() => ({ entries: {}, initialized: true }));
		await syncTimelineKv(1);
		const getPutCalls = () =>
			fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

		localStorage.setItem("PstStrenghParam", "before-switch");
		setSyncUserId(2);
		expect(getPutCalls()).toHaveLength(1);
		expect(getPutCalls()[0][1]?.keepalive).toBe(true);
		expect(JSON.parse(String(getPutCalls()[0][1]?.body))).toEqual({
			user: 1,
			entries: {
				PstStrenghParam: {
					value: "before-switch",
					baseVersion: 0,
				},
			},
		});

		localStorage.setItem("PstStrenghParam", "before-disable");
		disableServerSync();
		expect(getPutCalls()).toHaveLength(2);
		expect(getPutCalls()[1][1]?.keepalive).toBe(true);
		expect(JSON.parse(String(getPutCalls()[1][1]?.body))).toEqual({
			user: 1,
			entries: {
				PstStrenghParam: {
					value: "before-disable",
					baseVersion: 0,
				},
			},
		});

		// 無効化後の書き込みはキューに積まれないこと
		localStorage.setItem("PstStrenghParam", "after-disable");
		vi.advanceTimersByTime(1000);
		expect(getPutCalls()).toHaveLength(2);
	});

	test("stale local settings do not overwrite newer server settings", async () => {
		// This device last synced version 1 and edited based on it, but the
		// server is already at version 2 with a newer timestamp.
		localStorage.setItem("PstTeamTimelineCookingSettings", "stale-local");
		localStorage.setItem(
			"PstSyncKvMeta",
			JSON.stringify({
				PstTeamTimelineCookingSettings: {
					version: 1,
					updatedAt: "2026-12-20T00:00:00.000Z",
					localUpdatedAt: "2026-12-20T01:00:00.000Z",
				},
			}),
		);
		const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
		mockFetch(() => ({
			entries: { PstTeamTimelineCookingSettings: "newer-server" },
			meta: {
				PstTeamTimelineCookingSettings: {
					version: 2,
					updatedAt: "2026-12-20T02:00:00.000Z",
				},
			},
			initialized: true,
		}));
		await syncTimelineKv(1);
		expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
			"newer-server",
		);
		expect(alertSpy).toHaveBeenCalled();
		alertSpy.mockRestore();
	});

	test("offline edit based on current server version is kept and pushed conditionally", async () => {
		vi.useFakeTimers();
		localStorage.setItem("PstTeamTimelineCookingSettings", "newer-local");
		localStorage.setItem(
			"PstSyncKvMeta",
			JSON.stringify({
				PstTeamTimelineCookingSettings: {
					version: 2,
					updatedAt: "2026-12-20T02:00:00.000Z",
					localUpdatedAt: "2026-12-20T03:00:00.000Z",
				},
			}),
		);
		const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
		const fetchMock = mockFetch((_url, init) => {
			if (init?.method === "PUT") {
				return { ok: true, applied: {}, conflicts: [] };
			}
			return {
				entries: { PstTeamTimelineCookingSettings: "older-server" },
				meta: {
					PstTeamTimelineCookingSettings: {
						version: 2,
						updatedAt: "2026-12-20T02:00:00.000Z",
					},
				},
				initialized: true,
			};
		});
		await syncTimelineKv(1);
		expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
			"newer-local",
		);
		vi.advanceTimersByTime(800);
		const putCalls = fetchMock.mock.calls.filter(
			([, init]) => init?.method === "PUT",
		);
		expect(putCalls).toHaveLength(1);
		expect(JSON.parse(String(putCalls[0][1]?.body))).toEqual({
			user: 1,
			entries: {
				PstTeamTimelineCookingSettings: {
					value: "newer-local",
					baseVersion: 2,
				},
			},
		});
		alertSpy.mockRestore();
	});
	test("stale version with newer edit timestamp still loses to server on load", async () => {
		vi.useFakeTimers();
		// Regression: a page left open stamps stale content with a fresh
		// edit time; that must not beat a newer server version.
		localStorage.setItem("PstTeamTimelineCookingSettings", "stale-local");
		localStorage.setItem(
			"PstSyncKvMeta",
			JSON.stringify({
				PstTeamTimelineCookingSettings: {
					version: 1,
					updatedAt: "2026-12-20T00:00:00.000Z",
					localUpdatedAt: "2999-01-01T00:00:00.000Z",
				},
			}),
		);
		const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
		const fetchMock = mockFetch(() => ({
			entries: { PstTeamTimelineCookingSettings: "newer-server" },
			meta: {
				PstTeamTimelineCookingSettings: {
					version: 2,
					updatedAt: "2026-12-20T02:00:00.000Z",
				},
			},
			initialized: true,
		}));
		await syncTimelineKv(1);
		expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
			"newer-server",
		);
		expect(alertSpy).toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(
			fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT"),
		).toHaveLength(0);
		alertSpy.mockRestore();
	});

	test("push conflict adopts server value and notifies", async () => {
		vi.useFakeTimers();
		localStorage.setItem(
			"PstSyncKvMeta",
			JSON.stringify({
				PstTeamTimelineCookingSettings: {
					version: 1,
					updatedAt: "2026-12-20T00:00:00.000Z",
				},
			}),
		);
		const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
		mockFetch((_url, init) => {
			if (init?.method === "PUT") {
				return {
					ok: false,
					applied: {},
					conflicts: [
						{
							key: "PstTeamTimelineCookingSettings",
							value: "server-wins",
							version: 2,
							updatedAt: "2026-12-20T02:00:00.000Z",
						},
					],
				};
			}
			return {
				entries: { PstTeamTimelineCookingSettings: "server-v1" },
				meta: {
					PstTeamTimelineCookingSettings: {
						version: 1,
						updatedAt: "2026-12-20T00:00:00.000Z",
					},
				},
				initialized: true,
			};
		});
		await syncTimelineKv(1);
		localStorage.setItem("PstTeamTimelineCookingSettings", "stale-edit");
		vi.advanceTimersByTime(800);
		await vi.waitFor(() => {
			expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
				"server-wins",
			);
		});
		expect(alertSpy).toHaveBeenCalled();
		alertSpy.mockRestore();
	});

	test("keepalive push conflict notice is shown on next load", async () => {
		localStorage.setItem(
			"PstSyncKvMeta",
			JSON.stringify({
				PstTeamTimelineCookingSettings: {
					version: 1,
					updatedAt: "2026-12-20T00:00:00.000Z",
				},
			}),
		);
		const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
		let putCount = 0;
		mockFetch((_url, init) => {
			if (init?.method === "PUT") {
				putCount += 1;
				return {
					ok: false,
					applied: {},
					conflicts: [
						{
							key: "PstTeamTimelineCookingSettings",
							value: "server-wins",
							version: 2,
							updatedAt: "2026-12-20T02:00:00.000Z",
						},
					],
				};
			}
			return {
				entries: {
					PstTeamTimelineCookingSettings:
						putCount > 0 ? "server-wins" : "server-v1",
				},
				meta: {
					PstTeamTimelineCookingSettings: {
						version: putCount > 0 ? 2 : 1,
						updatedAt: "2026-12-20T02:00:00.000Z",
					},
				},
				initialized: true,
			};
		});
		await syncTimelineKv(1);
		localStorage.setItem("PstTeamTimelineCookingSettings", "stale-edit");
		window.dispatchEvent(new Event("pagehide"));
		await vi.waitFor(() => {
			expect(localStorage.getItem("PstTeamTimelineCookingSettings")).toBe(
				"server-wins",
			);
		});
		expect(alertSpy).not.toHaveBeenCalled();
		await syncTimelineKv(1);
		expect(alertSpy).toHaveBeenCalled();
		alertSpy.mockRestore();
	});
});

describe("server sync disabled by default", () => {
	test("sync functions do not fetch when VITE_SERVER_SYNC is unset", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "");
		vi.resetModules();
		const mod = await import("./ServerSync.js");
		expect(mod.SERVER_SYNC_ENABLED).toBe(false);
		const fetchMock = mockFetch(() => ({}));
		localStorage.setItem("PstPokeBox", JSON.stringify(["keep"]));
		localStorage.setItem("PstTeamTimelineTeamSetsV1", "keep");
		await mod.syncBoxMirror(1);
		await mod.syncTimelineKv(1);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(localStorage.getItem("PstPokeBox")).toBe(JSON.stringify(["keep"]));
		expect(localStorage.getItem("PstTeamTimelineTeamSetsV1")).toBe("keep");
		vi.unstubAllEnvs();
	});
});

describe("device not opted in", () => {
	test("no sync until explicitly enabled on this device", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "1");
		vi.resetModules();
		const mod = await import("./ServerSync.js");
		expect(mod.SERVER_SYNC_ENABLED).toBe(true);
		localStorage.removeItem("PstSyncEnabled");
		expect(mod.isServerSyncActive()).toBe(false);
		const fetchMock = mockFetch(() => ({
			items: [],
			needsInit: true,
			entries: {},
			initialized: false,
		}));
		await mod.syncBoxMirror(1);
		await mod.syncTimelineKv(1);
		expect(fetchMock).not.toHaveBeenCalled();

		mod.enableServerSync(2);
		expect(mod.isServerSyncActive()).toBe(true);
		expect(mod.getSyncUserId()).toBe(2);
		await mod.syncBoxMirror(2);
		expect(fetchMock).toHaveBeenCalled();
		vi.unstubAllEnvs();
	});
});
