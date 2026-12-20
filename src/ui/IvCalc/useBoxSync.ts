import React from "react";
import { type BoxRepository, diffBoxItems } from "../../util/Box/BoxRepository";
import { LocalBoxRepository } from "../../util/Box/LocalBoxRepository";
import type PokemonBox from "../../util/Box/PokemonBox";
import type { PokemonBoxItem } from "../../util/Box/PokemonBox";
import { RemoteBoxRepository } from "../../util/Box/RemoteBoxRepository";
import { type SaveStatus, SaveTracker } from "../../util/Box/SaveTracker";
import {
	HttpBoxApi,
	isServerSyncActive,
	type SyncUserId,
	waitForBoxMirror,
} from "../../util/ServerSync";
import type { BoxStatus, IvAction } from "./IvState";

/**
 * Custom React hook to load and save the box.
 *
 * The box is loaded from the self-hosted sync server for the selected
 * user, and changes of `box` are saved back to it. When the server box
 * has never been initialized, items in localStorage are imported (the
 * first synced device becomes authoritative). If the server cannot be
 * reached, the local box is used as a fallback.
 * Saving is reported as the returned status, and leaving the page while
 * saving is warned.
 *
 * @param box Current box.
 * @param boxStatus Current box status.
 * @param reloadCount Reload the box when this value changes.
 * @param userId Selected sync user.
 * @param dispatch Dispatch function of IvState.
 * @returns Status of saving to the server.
 *          `saved` returns to `idle` after a while.
 */
export function useBoxSync(
	box: PokemonBox,
	boxStatus: BoxStatus,
	reloadCount: number,
	userId: SyncUserId,
	dispatch: (action: IvAction) => void,
): SaveStatus {
	// Repository of the current user.
	// Reused on reload so that it can wait for pending saves.
	const repoRef = React.useRef<{
		userId: SyncUserId;
		repo: BoxRepository;
	} | null>(null);
	// Repository and the items last loaded from or saved to it
	const syncRef = React.useRef<{
		repo: BoxRepository;
		items: PokemonBoxItem[];
	} | null>(null);
	const [saveStatus, setSaveStatus] = React.useState<SaveStatus>("idle");
	const [tracker] = React.useState(() => new SaveTracker(setSaveStatus));
	const isSaving = saveStatus === "saving";

	// Load the box when the user changes or reload is requested.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reload when reloadCount changes
	React.useEffect(() => {
		let cancelled = false;
		syncRef.current = null;
		dispatch({ type: "boxLoading" });

		const cached = repoRef.current;
		const repo =
			cached !== null && cached.userId === userId
				? cached.repo
				: isServerSyncActive()
					? new RemoteBoxRepository(new HttpBoxApi(userId))
					: new LocalBoxRepository();
		repoRef.current = { userId, repo };
		const loadBox = async () => {
			// 起動時の初期ミラー同期がタイムアウト後に実行中なら完了を待ち、重複インポートを防ぐ
			if (isServerSyncActive()) {
				await waitForBoxMirror();
				if (cancelled) {
					return;
				}
			}
			try {
				const { items, needsInit } = await repo.load();
				if (cancelled) {
					return;
				}
				syncRef.current = { repo, items };
				dispatch({ type: "boxLoaded", payload: { items } });
				mirrorBoxToLocalStorage(items);

				// Import the local box into the uninitialized server box.
				// Imported items are saved in the background like other changes.
				if (needsInit) {
					const localItems = await loadLocalItems();
					if (!cancelled && localItems.length > 0) {
						dispatch({
							type: "importItems",
							payload: { entries: localItems },
						});
					}
				}
			} catch (e: unknown) {
				// Server unreachable: fall back to the local box so the app
				// stays usable. Changes are saved locally only.
				console.error(e);
				const localRepo = new LocalBoxRepository();
				try {
					const { items } = await localRepo.load();
					if (!cancelled) {
						syncRef.current = { repo: localRepo, items };
						dispatch({ type: "boxLoaded", payload: { items } });
						dispatch({
							type: "showAlert",
							payload: {
								message: "sync server unavailable; using local box",
							},
						});
					}
				} catch (e2) {
					console.error(e2);
					if (!cancelled) {
						dispatch({ type: "boxLoadFailed" });
					}
				}
			}
		};
		void loadBox();
		return () => {
			cancelled = true;
		};
	}, [userId, reloadCount, dispatch]);

	// Save the changes of the box
	React.useEffect(() => {
		const sync = syncRef.current;
		if (sync === null || boxStatus !== "ready" || sync.items === box.items) {
			return;
		}
		const ops = diffBoxItems(sync.items, box.items);
		sync.items = box.items;
		if (ops.length === 0) {
			return;
		}

		let promise = sync.repo
			.apply(ops, box.items)
			.then(() => mirrorBoxToLocalStorage(box.items));
		if (sync.repo.isRemote) {
			promise = tracker.track(promise);
		}
		promise.catch((e: unknown) => {
			console.error(e);
			dispatch({
				type: "showAlert",
				payload: { message: "failed to save box" },
			});
		});
	}, [box, boxStatus, dispatch, tracker]);

	// Warn before leaving the page while saving
	React.useEffect(() => {
		if (!isSaving) {
			return;
		}
		const handler = (e: BeforeUnloadEvent) => {
			if (tracker.isSaving) {
				e.preventDefault();
			}
		};
		window.addEventListener("beforeunload", handler);
		return () => window.removeEventListener("beforeunload", handler);
	}, [isSaving, tracker]);

	// Hide "saved" after a while
	React.useEffect(() => {
		if (saveStatus !== "saved") {
			return;
		}
		const timer = setTimeout(() => setSaveStatus("idle"), savedDuration);
		return () => clearTimeout(timer);
	}, [saveStatus]);

	return saveStatus;
}

/** Duration in milliseconds to keep showing "saved". */
const savedDuration = 2000;

/**
 * Load items saved in localStorage.
 * @returns Loaded items, or an empty array if loading fails.
 */
async function loadLocalItems(): Promise<PokemonBoxItem[]> {
	try {
		return (await new LocalBoxRepository().load()).items;
	} catch (e) {
		console.error(e);
		return [];
	}
}

/**
 * Mirror the box into localStorage (`PstPokeBox`) so TeamTimeline and
 * offline fallback see the same data.
 */
function mirrorBoxToLocalStorage(items: PokemonBoxItem[]): void {
	try {
		localStorage.setItem(
			"PstPokeBox",
			JSON.stringify(items.map((x) => x.serialize())),
		);
	} catch (e) {
		console.error(e);
	}
}
