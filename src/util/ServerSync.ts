import type {
	BoxApi,
	RemoteBoxEntry,
	RemoteBoxItems,
} from "./Box/RemoteBoxApi";

/**
 * Self-hosted sync server (see `server/` in this repository).
 *
 * The site is served by Caddy on the same host, which proxies
 * `/pokesleep-api/*` to the sync server. There is no authentication for
 * human users: the site is reachable only inside the tailnet and the two
 * family users may see each other's data, so switching users is just a
 * selection stored in localStorage.
 */
export const SYNC_API_BASE = "/pokesleep-api/api";

/**
 * Whether the self-hosted server sync is enabled in this build.
 *
 * Off by default: a plain clone/build uses localStorage only and never
 * contacts the sync server. Enable it by building with
 * `VITE_SERVER_SYNC=1` (the deploy script does this). The server has no
 * human authentication, so only enable it in a closed environment such
 * as a tailnet. See `server/README.md`.
 */
export const SERVER_SYNC_ENABLED =
	// @ts-expect-error import.meta is provided by Vite (ESM build)
	import.meta.env.VITE_SERVER_SYNC === "1";

const USER_STORAGE_KEY = "PstSyncUser";
const ENABLED_STORAGE_KEY = "PstSyncEnabled";

/**
 * Whether server sync is active on this device: the build must enable it
 * and the user must have explicitly opted in on this device (stored in
 * localStorage). Until then the app uses localStorage only and never
 * uploads or overwrites anything, so the device that should become
 * authoritative can opt in first.
 */
export function isServerSyncActive(): boolean {
	if (!SERVER_SYNC_ENABLED) {
		return false;
	}
	try {
		return localStorage.getItem(ENABLED_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

/** Opt this device in to server sync as the given user (no reload). */
export function enableServerSync(userId: SyncUserId): void {
	try {
		localStorage.setItem(USER_STORAGE_KEY, String(userId));
		localStorage.setItem(ENABLED_STORAGE_KEY, "1");
	} catch {
		// ignore: sync stays inactive without localStorage
	}
}

/** この端末のサーバー同期を無効化し、ローカルデータのみで再読み込みする。 */
export function disableServerSync(): void {
	// 無効化によるリロード前に保留中の KV 変更を送信し、以降の監視対象ユーザーを解除する
	flushPendingKv(true);
	activeKvUserId = null;
	try {
		localStorage.removeItem(ENABLED_STORAGE_KEY);
	} catch {
		// ignore
	}
	window.location.reload();
}

/**
 * Whether the server box for the user is already initialized. When it is,
 * enabling sync on this device overwrites the local box, so the UI asks
 * for confirmation first. Throws when the server cannot be reached.
 */
export async function isServerBoxInitialized(
	userId: SyncUserId,
): Promise<boolean> {
	const { needsInit } = await new HttpBoxApi(userId).getBoxItems();
	return !needsInit;
}

export const SYNC_USER_IDS = [1, 2] as const;
export type SyncUserId = (typeof SYNC_USER_IDS)[number];

/** Display names of the two family users (seeded as A / M on the server). */
export const SYNC_USER_NAMES: Record<SyncUserId, string> = {
	1: "A",
	2: "M",
};

/** Currently selected sync user (defaults to user 1). */
export function getSyncUserId(): SyncUserId {
	try {
		return localStorage.getItem(USER_STORAGE_KEY) === "2" ? 2 : 1;
	} catch {
		return 1;
	}
}

/** 同期ユーザーを切り替え、全画面がそのユーザーのデータを再読み込みするようリロードする。 */
export function setSyncUserId(userId: SyncUserId): void {
	// ユーザー切り替え前に旧ユーザー向けの保留中 KV 変更を送信する
	flushPendingKv(true);
	try {
		localStorage.setItem(USER_STORAGE_KEY, String(userId));
	} catch {
		// ignore: reload still applies the default user
	}
	window.location.reload();
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(`${SYNC_API_BASE}${path}`, {
		...init,
		headers: { "Content-Type": "application/json", ...init?.headers },
	});
	if (!res.ok) {
		throw new Error(`sync server error: ${res.status} ${path}`);
	}
	return (await res.json()) as T;
}

/** BoxApi implementation backed by the sync server. */
export class HttpBoxApi implements BoxApi {
	private readonly userId: SyncUserId;

	constructor(userId: SyncUserId = getSyncUserId()) {
		this.userId = userId;
	}

	async getBoxItems(): Promise<RemoteBoxItems> {
		return requestJson<RemoteBoxItems>(`/box?user=${this.userId}`);
	}

	async addBoxItems(data: string[]): Promise<string[]> {
		const ret = await requestJson<{ ids: string[] }>("/box/items", {
			method: "POST",
			body: JSON.stringify({ user: this.userId, data }),
		});
		return ret.ids;
	}

	async updateBoxItems(entries: RemoteBoxEntry[]): Promise<void> {
		await requestJson("/box/items", {
			method: "PUT",
			body: JSON.stringify({ user: this.userId, entries }),
		});
	}

	async deleteBoxItems(ids: string[]): Promise<void> {
		await requestJson("/box/items", {
			method: "DELETE",
			body: JSON.stringify({ user: this.userId, ids }),
		});
	}
}

/**
 * localStorage keys synced as key-value pairs (timeline settings).
 * The box itself is synced separately and is not included.
 */
export function isSyncedKvKey(key: string): boolean {
	return key.startsWith("PstTeamTimeline") || key === "PstStrenghParam";
}

function localKvEntries(): Record<string, string> {
	const entries: Record<string, string> = {};
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key !== null && isSyncedKvKey(key)) {
			const value = localStorage.getItem(key);
			if (value !== null) {
				entries[key] = value;
			}
		}
	}
	return entries;
}

let applyingRemoteKv = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let activeKvUserId: SyncUserId | null = null;
let kvHooksInstalled = false;
let originalStorageProto: Storage | null = null;
let originalProtoSetItem: ((key: string, value: string) => void) | null = null;
let originalProtoRemoveItem: ((key: string) => void) | null = null;
let inFlightBoxMirror: Promise<void> | null = null;
const pendingKv = new Map<string, string | null>();

/**
 * Per-key sync metadata kept on this device (not synced itself):
 * the server version/updatedAt last seen, and when this device last
 * edited the key. Pushes carry the last-seen server version as
 * baseVersion so the server can reject a stale device's edit instead
 * of letting it overwrite newer settings.
 */
const KV_META_STORAGE_KEY = "PstSyncKvMeta";
interface KvMetaEntry {
	version: number;
	updatedAt: string | null;
	localUpdatedAt?: string;
}
type KvMeta = Record<string, KvMetaEntry>;

function loadKvMeta(): KvMeta {
	try {
		const raw = localStorage.getItem(KV_META_STORAGE_KEY);
		if (!raw) {
			return {};
		}
		const parsed: unknown = JSON.parse(raw);
		return parsed !== null && typeof parsed === "object"
			? (parsed as KvMeta)
			: {};
	} catch {
		return {};
	}
}

function saveKvMeta(meta: KvMeta): void {
	try {
		localStorage.setItem(KV_META_STORAGE_KEY, JSON.stringify(meta));
	} catch {
		// ignore: conflict protection degrades to server-wins on load
	}
}

const KV_CONFLICT_NOTICE_KEY = "PstSyncKvConflictNotice";

function notifyKvConflict(keys: string[]): void {
	if (keys.length === 0) {
		return;
	}
	console.warn("settings sync conflict", "server", keys);
	try {
		window.alert(
			`設定が他の端末で更新されていたため、サーバー側の新しい設定を優先しました（この端末の変更は反映されていません）: ${keys.join(", ")}`,
		);
	} catch {
		// ignore: notification is best-effort
	}
}

/**
 * 競合通知を次回読み込み時まで保留する。pagehide 等の keepalive 送信では
 * その場で通知・再読み込みできないため、通知内容だけを残しておく。
 */
function stashKvConflictNotice(keys: string[]): void {
	try {
		const raw = localStorage.getItem(KV_CONFLICT_NOTICE_KEY);
		const existing: unknown = raw ? JSON.parse(raw) : [];
		const merged = new Set<string>(
			Array.isArray(existing)
				? existing.filter((k): k is string => typeof k === "string")
				: [],
		);
		for (const key of keys) merged.add(key);
		localStorage.setItem(KV_CONFLICT_NOTICE_KEY, JSON.stringify([...merged]));
	} catch {
		// ignore: notification is best-effort
	}
}

function showStashedKvConflictNotice(): void {
	try {
		const raw = localStorage.getItem(KV_CONFLICT_NOTICE_KEY);
		if (!raw) return;
		localStorage.removeItem(KV_CONFLICT_NOTICE_KEY);
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			notifyKvConflict(
				parsed.filter((k): k is string => typeof k === "string"),
			);
		}
	} catch {
		// ignore: notification is best-effort
	}
}

/**
 * 保留中の KV 変更をデバウンス待ちせず即時サーバーへ送信する。
 * アンロード・リロード時は keepalive を有効にして送信完了を保つ。
 * @param keepalive fetch に keepalive: true を付与するかどうか。
 */
export function flushPendingKv(keepalive = false): void {
	if (pushTimer !== null) {
		clearTimeout(pushTimer);
		pushTimer = null;
	}
	if (pendingKv.size === 0 || activeKvUserId === null) {
		return;
	}
	const userId = activeKvUserId;
	const meta = loadKvMeta();
	const entries: Record<string, { value: string | null; baseVersion: number }> =
		{};
	for (const [key, value] of pendingKv) {
		entries[key] = {
			value,
			baseVersion: meta[key]?.version ?? 0,
		};
	}
	pendingKv.clear();
	requestJson<{
		applied?: Record<string, { version: number; updatedAt: string | null }>;
		conflicts?: {
			key: string;
			value: string | null;
			version: number;
			updatedAt: string | null;
		}[];
	}>("/kv", {
		method: "PUT",
		body: JSON.stringify({ user: userId, entries }),
		...(keepalive ? { keepalive: true } : {}),
	})
		.then((result) => {
			const nextMeta = loadKvMeta();
			for (const [key, applied] of Object.entries(result.applied ?? {})) {
				nextMeta[key] = {
					version: applied.version,
					updatedAt: applied.updatedAt,
					localUpdatedAt: nextMeta[key]?.localUpdatedAt,
				};
			}
			const conflicts = result.conflicts ?? [];
			if (conflicts.length > 0) {
				// A newer server value won; adopt it locally so this device
				// does not keep editing (and re-pushing) the stale value.
				applyingRemoteKv = true;
				try {
					for (const conflict of conflicts) {
						if (conflict.value === null) {
							localStorage.removeItem(conflict.key);
						} else {
							localStorage.setItem(conflict.key, conflict.value);
						}
						nextMeta[conflict.key] = {
							version: conflict.version,
							updatedAt: conflict.updatedAt,
						};
					}
				} finally {
					applyingRemoteKv = false;
				}
			}
			saveKvMeta(nextMeta);
			if (conflicts.length > 0) {
				if (keepalive) {
					// The page is going away; the server values are already
					// adopted in localStorage, and the notice is shown on
					// the next load instead of reloading now.
					stashKvConflictNotice(conflicts.map((c) => c.key));
				} else {
					notifyKvConflict(conflicts.map((c) => c.key));
					window.location.reload();
				}
			}
		})
		.catch((e: unknown) => {
			console.error("failed to sync settings", e);
		});
}

function scheduleKvPush(): void {
	if (pushTimer !== null) {
		clearTimeout(pushTimer);
	}
	pushTimer = setTimeout(() => {
		flushPendingKv(false);
	}, 800);
}

function handlePageHide(): void {
	flushPendingKv(true);
}

function handleVisibilityChange(): void {
	if (document.visibilityState === "hidden") {
		flushPendingKv(true);
	}
}

/**
 * localStorage への書き込み監視とページ離脱時のフラッシュリスナーを登録する。
 * 二重登録や二重ラップを防ぐため一度だけ初期化する。
 */
function installKvHooks(): void {
	if (kvHooksInstalled) {
		return;
	}
	const storageProto = Object.getPrototypeOf(localStorage) as Storage | null;
	if (storageProto === null) {
		return;
	}
	kvHooksInstalled = true;
	originalStorageProto = storageProto;
	// WebIDL の名前付きセッターにより localStorage への直接代入はストレージキー書き込みに
	// なるため、Storage.prototype をラップして this === localStorage のときだけ監視する
	const originalGetItem = storageProto.getItem;
	const originalSetItem = storageProto.setItem;
	const originalRemoveItem = storageProto.removeItem;
	originalProtoSetItem = originalSetItem;
	originalProtoRemoveItem = originalRemoveItem;
	storageProto.setItem = function (this: Storage, key: string, value: string) {
		if (
			this !== localStorage ||
			applyingRemoteKv ||
			activeKvUserId === null ||
			!isSyncedKvKey(key)
		) {
			originalSetItem.call(this, key, value);
			return;
		}
		const previous = originalGetItem.call(this, key);
		originalSetItem.call(this, key, value);
		if (previous !== value) {
			const now = new Date().toISOString();
			const meta = loadKvMeta();
			meta[key] = {
				version: meta[key]?.version ?? 0,
				updatedAt: meta[key]?.updatedAt ?? null,
				localUpdatedAt: now,
			};
			saveKvMeta(meta);
			pendingKv.set(key, value);
			scheduleKvPush();
		}
	};
	storageProto.removeItem = function (this: Storage, key: string) {
		if (
			this !== localStorage ||
			applyingRemoteKv ||
			activeKvUserId === null ||
			!isSyncedKvKey(key)
		) {
			originalRemoveItem.call(this, key);
			return;
		}
		const previous = originalGetItem.call(this, key);
		originalRemoveItem.call(this, key);
		if (previous !== null) {
			const now = new Date().toISOString();
			const meta = loadKvMeta();
			meta[key] = {
				version: meta[key]?.version ?? 0,
				updatedAt: meta[key]?.updatedAt ?? null,
				localUpdatedAt: now,
			};
			saveKvMeta(meta);
			pendingKv.set(key, null);
			scheduleKvPush();
		}
	};
	window.addEventListener("pagehide", handlePageHide);
	document.addEventListener("visibilitychange", handleVisibilityChange);
}

/**
 * テスト用: localStorage フック・イベントリスナー・保留中の KV 状態を完全に初期化する。
 */
export function resetKvSyncForTest(): void {
	if (pushTimer !== null) {
		clearTimeout(pushTimer);
		pushTimer = null;
	}
	pendingKv.clear();
	activeKvUserId = null;
	if (kvHooksInstalled) {
		if (originalStorageProto !== null) {
			if (originalProtoSetItem !== null) {
				originalStorageProto.setItem = originalProtoSetItem;
			}
			if (originalProtoRemoveItem !== null) {
				originalStorageProto.removeItem = originalProtoRemoveItem;
			}
		}
		window.removeEventListener("pagehide", handlePageHide);
		document.removeEventListener("visibilitychange", handleVisibilityChange);
		kvHooksInstalled = false;
		originalStorageProto = null;
		originalProtoSetItem = null;
		originalProtoRemoveItem = null;
	}
}

/**
 * Synchronize timeline settings with the server before the app renders.
 *
 * If the server has no settings for this user yet, this device's
 * localStorage is uploaded and becomes authoritative. Otherwise the
 * server values overwrite localStorage (later devices lose their local
 * settings, as agreed). Afterwards, writes to synced keys are pushed
 * back to the server (debounced).
 *
 * Failures are non-fatal: the app starts with local data.
 */
export async function syncTimelineKv(
	userId: SyncUserId = getSyncUserId(),
): Promise<void> {
	if (!isServerSyncActive()) {
		return;
	}
	try {
		const {
			entries,
			meta: serverMeta,
			initialized,
		} = await requestJson<{
			entries: Record<string, string>;
			meta?: Record<string, { version: number; updatedAt: string | null }>;
			initialized: boolean;
		}>(`/kv?user=${userId}`);
		const localMeta = loadKvMeta();
		const nextMeta: KvMeta = { ...localMeta };
		if (!initialized) {
			const local = localKvEntries();
			if (Object.keys(local).length > 0) {
				// Conditional on version 0 so that another device claiming
				// the server first is not overwritten by this upload.
				const entries = Object.fromEntries(
					Object.entries(local).map(([key, value]) => [
						key,
						{ value, baseVersion: 0 },
					]),
				);
				const result = await requestJson<{
					applied?: Record<
						string,
						{ version: number; updatedAt: string | null }
					>;
					conflicts?: {
						key: string;
						value: string | null;
						version: number;
						updatedAt: string | null;
					}[];
				}>("/kv", {
					method: "PUT",
					body: JSON.stringify({ user: userId, entries }),
				});
				for (const [key, applied] of Object.entries(result.applied ?? {})) {
					nextMeta[key] = {
						version: applied.version,
						updatedAt: applied.updatedAt,
						localUpdatedAt: nextMeta[key]?.localUpdatedAt,
					};
				}
				const conflicts = result.conflicts ?? [];
				if (conflicts.length > 0) {
					applyingRemoteKv = true;
					try {
						for (const conflict of conflicts) {
							if (conflict.value === null) {
								localStorage.removeItem(conflict.key);
							} else {
								localStorage.setItem(conflict.key, conflict.value);
							}
							nextMeta[conflict.key] = {
								version: conflict.version,
								updatedAt: conflict.updatedAt,
							};
						}
					} finally {
						applyingRemoteKv = false;
					}
					notifyKvConflict(conflicts.map((c) => c.key));
				}
			}
		} else {
			const local = localKvEntries();
			const serverWonConflicts: string[] = [];
			applyingRemoteKv = true;
			try {
				for (const key of Object.keys(local)) {
					if (!(key in entries)) {
						if (
							(localMeta[key]?.version ?? 0) > 0 ||
							Object.keys(localMeta).length === 0
						) {
							// Deleted on the server, or this device has never
							// synced and the server is authoritative.
							localStorage.removeItem(key);
							delete nextMeta[key];
						} else {
							// Created on this device while offline; push it.
							pendingKv.set(key, local[key]);
						}
					}
				}
				for (const [key, value] of Object.entries(entries)) {
					if (!isSyncedKvKey(key)) {
						continue;
					}
					const server = serverMeta?.[key] ?? {
						version: 0,
						updatedAt: null,
					};
					const mine = localMeta[key];
					const localValue = local[key];
					const localEditedAt = mine?.localUpdatedAt;
					if (
						localValue !== undefined &&
						localValue !== value &&
						localEditedAt !== undefined &&
						(mine?.version ?? 0) === server.version
					) {
						// Offline edit based on the current server version:
						// keep and push it (conditional on that version).
						nextMeta[key] = {
							version: server.version,
							updatedAt: server.updatedAt,
							localUpdatedAt: localEditedAt,
						};
						pendingKv.set(key, localValue);
						continue;
					}
					if (
						localValue !== undefined &&
						localValue !== value &&
						localEditedAt !== undefined &&
						(mine?.version ?? 0) !== server.version
					) {
						// Version mismatch: the server value always wins,
						// however fresh this device's edit timestamp is. A
						// page left open can stamp stale content as a new
						// edit, so timestamps must not decide conflicts.
						serverWonConflicts.push(key);
					}
					localStorage.setItem(key, value);
					nextMeta[key] = {
						version: server.version,
						updatedAt: server.updatedAt,
					};
				}
			} finally {
				applyingRemoteKv = false;
			}
			notifyKvConflict(serverWonConflicts);
		}
		saveKvMeta(nextMeta);
	} catch (e) {
		console.error("failed to load synced settings; using local data", e);
		return;
	}

	showStashedKvConflictNotice();
	activeKvUserId = userId;
	installKvHooks();
	if (pendingKv.size > 0) {
		scheduleKvPush();
	}
}

/**
 * 実行中の syncBoxMirror() があれば完了を待つ。
 * 実行中でなければ即時解決し、失敗時にも reject しない。
 */
export async function waitForBoxMirror(): Promise<void> {
	if (inFlightBoxMirror !== null) {
		await inFlightBoxMirror;
	}
}

/**
 * Synchronize the box with the server before the app renders, mirroring
 * the result into localStorage (`PstPokeBox`).
 *
 * TeamTimeline reads that entry directly, and the IV calculator uses it
 * as an offline cache / first-sync source. If the server box has never
 * been initialized, this device's local box is uploaded and becomes
 * authoritative; otherwise the server box overwrites the local mirror.
 * Failures are non-fatal: the app starts with the local box.
 */
export function syncBoxMirror(
	userId: SyncUserId = getSyncUserId(),
): Promise<void> {
	if (!isServerSyncActive()) {
		return Promise.resolve();
	}
	const promise = (async () => {
		try {
			const api = new HttpBoxApi(userId);
			const { items, needsInit, version } = await api.getBoxItems();
			if (needsInit) {
				const local = readLocalBoxEntries();
				if (local.length > 0) {
					await api.addBoxItems(local);
				}
				return;
			}
			// The server box always wins over the local mirror; record its
			// version so later changes are detectable. Box edits themselves
			// go through diff-based item operations, so a stale device
			// cannot resurrect deleted items by re-uploading its mirror.
			localStorage.setItem(
				"PstPokeBox",
				JSON.stringify(items.map((x) => x.data)),
			);
			if (version !== undefined) {
				localStorage.setItem("PstSyncBoxVersion", String(version));
			}
		} catch (e) {
			console.error("failed to sync box; using local box", e);
		}
	})().finally(() => {
		if (inFlightBoxMirror === promise) {
			inFlightBoxMirror = null;
		}
	});
	inFlightBoxMirror = promise;
	return promise;
}

function readLocalBoxEntries(): string[] {
	try {
		const data = localStorage.getItem("PstPokeBox");
		if (data === null) {
			return [];
		}
		const json: unknown = JSON.parse(data);
		return Array.isArray(json)
			? json.filter((x): x is string => typeof x === "string")
			: [];
	} catch {
		return [];
	}
}
