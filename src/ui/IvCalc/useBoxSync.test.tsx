// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import PokemonBox from "../../util/Box/PokemonBox";
import type { IvAction } from "./IvState";

function createDeferred<T = void>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.resetModules();
	localStorage.clear();
});

describe("useBoxSync", () => {
	test("サーバー同期有効時は進行中の syncBoxMirror() が終わるまで box 読み込みを待つ", async () => {
		vi.stubEnv("VITE_SERVER_SYNC", "1");
		vi.resetModules();
		localStorage.setItem("PstSyncEnabled", "1");
		localStorage.setItem("PstSyncUser", "1");

		const serverSync = await import("../../util/ServerSync.js");
		const { useBoxSync } = await import("./useBoxSync.js");

		const mirrorDeferred = createDeferred<{
			ok: boolean;
			status: number;
			json: () => Promise<unknown>;
		}>();
		const calls: string[] = [];
		let fetchCount = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn((url: string) => {
				fetchCount++;
				calls.push(`${fetchCount}:${url}`);
				if (fetchCount === 1) {
					// 1 回目は syncBoxMirror() の GET /box
					return mirrorDeferred.promise;
				}
				// 2 回目は useBoxSync の repo.load()
				return Promise.resolve({
					ok: true,
					status: 200,
					json: async () => ({ items: [], needsInit: false }),
				});
			}),
		);

		const mirrorPromise = serverSync.syncBoxMirror(1);
		const dispatch = vi.fn<(action: IvAction) => void>();
		const box = new PokemonBox();

		function Harness() {
			useBoxSync(box, "loading", 0, 1, dispatch);
			return null;
		}

		render(<Harness />);

		// syncBoxMirror() 完了前は repo.load() の fetch が呼ばれない
		await Promise.resolve();
		await Promise.resolve();
		expect(calls).toHaveLength(1);

		// syncBoxMirror() が完了すると repo.load() が実行される
		mirrorDeferred.resolve({
			ok: true,
			status: 200,
			json: async () => ({ items: [], needsInit: false }),
		});
		await mirrorPromise;
		await waitFor(() => {
			expect(calls).toHaveLength(2);
		});
		expect(dispatch).toHaveBeenCalledWith({
			type: "boxLoaded",
			payload: { items: [] },
		});
	}, 15000);
});
