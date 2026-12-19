import { afterEach, describe, expect, test, vi } from "vitest";
import {
	getSyncUserId,
	HttpBoxApi,
	isSyncedKvKey,
	syncBoxMirror,
	syncTimelineKv,
} from "./ServerSync";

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
	vi.unstubAllGlobals();
	localStorage.clear();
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
			{ user: 1, entries: { PstTeamTimelineTeamSetsV1: "sets" } },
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
});
