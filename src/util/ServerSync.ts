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

const USER_STORAGE_KEY = "PstSyncUser";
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

/** Select a sync user and reload so every screen re-reads that user's data. */
export function setSyncUserId(userId: SyncUserId): void {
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
const pendingKv = new Map<string, string | null>();

function scheduleKvPush(userId: SyncUserId): void {
	if (pushTimer !== null) {
		clearTimeout(pushTimer);
	}
	pushTimer = setTimeout(() => {
		pushTimer = null;
		const entries = Object.fromEntries(pendingKv);
		pendingKv.clear();
		requestJson("/kv", {
			method: "PUT",
			body: JSON.stringify({ user: userId, entries }),
		}).catch((e: unknown) => {
			console.error("failed to sync settings", e);
		});
	}, 800);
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
	try {
		const { entries, initialized } = await requestJson<{
			entries: Record<string, string>;
			initialized: boolean;
		}>(`/kv?user=${userId}`);
		if (!initialized) {
			const local = localKvEntries();
			if (Object.keys(local).length > 0) {
				await requestJson("/kv", {
					method: "PUT",
					body: JSON.stringify({ user: userId, entries: local }),
				});
			}
		} else {
			applyingRemoteKv = true;
			try {
				for (const key of Object.keys(localKvEntries())) {
					if (!(key in entries)) {
						localStorage.removeItem(key);
					}
				}
				for (const [key, value] of Object.entries(entries)) {
					if (isSyncedKvKey(key)) {
						localStorage.setItem(key, value);
					}
				}
			} finally {
				applyingRemoteKv = false;
			}
		}
	} catch (e) {
		console.error("failed to load synced settings; using local data", e);
		return;
	}

	const originalSetItem = localStorage.setItem.bind(localStorage);
	const originalRemoveItem = localStorage.removeItem.bind(localStorage);
	localStorage.setItem = (key: string, value: string) => {
		originalSetItem(key, value);
		if (!applyingRemoteKv && isSyncedKvKey(key)) {
			pendingKv.set(key, value);
			scheduleKvPush(userId);
		}
	};
	localStorage.removeItem = (key: string) => {
		originalRemoveItem(key);
		if (!applyingRemoteKv && isSyncedKvKey(key)) {
			pendingKv.set(key, null);
			scheduleKvPush(userId);
		}
	};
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
export async function syncBoxMirror(
	userId: SyncUserId = getSyncUserId(),
): Promise<void> {
	try {
		const api = new HttpBoxApi(userId);
		const { items, needsInit } = await api.getBoxItems();
		if (needsInit) {
			const local = readLocalBoxEntries();
			if (local.length > 0) {
				await api.addBoxItems(local);
			}
			return;
		}
		localStorage.setItem(
			"PstPokeBox",
			JSON.stringify(items.map((x) => x.data)),
		);
	} catch (e) {
		console.error("failed to sync box; using local box", e);
	}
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
