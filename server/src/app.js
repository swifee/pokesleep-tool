import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { openDatabase, withTransaction } from "./db.js";

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_NAME_LENGTH = 100;
const MAX_KEY_LENGTH = 200;
const MAX_LOG_IDS = 50;
const DEFAULT_LOG_LIMIT = 100;
const MAX_LOG_LIMIT = 1000;

const CORS_HEADERS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization",
	"Access-Control-Max-Age": "86400",
};

class HttpError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

function badRequest(message) {
	return new HttpError(400, message);
}

function notFound(message) {
	return new HttpError(404, message);
}

function sendJson(res, status, body, extraHeaders = {}) {
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		...CORS_HEADERS,
		...extraHeaders,
	});
	res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
	const chunks = [];
	let total = 0;
	let tooLarge = false;
	for await (const chunk of req) {
		total += chunk.length;
		if (total > MAX_BODY_BYTES) {
			// Keep draining the request so the client can finish sending,
			// but stop buffering it.
			tooLarge = true;
			chunks.length = 0;
		} else if (!tooLarge) {
			chunks.push(chunk);
		}
	}
	if (tooLarge) {
		throw new HttpError(413, "request body too large");
	}
	const text = Buffer.concat(chunks).toString("utf8");
	if (text.trim() === "") {
		throw badRequest("request body is required");
	}
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw badRequest("invalid JSON");
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw badRequest("request body must be a JSON object");
	}
	return parsed;
}

// ---- validation helpers ---------------------------------------------------

function parseUserId(value) {
	if (typeof value === "number" && Number.isInteger(value) && value > 0) {
		return value;
	}
	if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) {
		return Number(value);
	}
	throw badRequest("user must be a positive integer");
}

function requireUser(db, userId) {
	const row = db.prepare("SELECT id, name FROM users WHERE id = ?").get(userId);
	if (!row) {
		throw notFound(`user not found: ${userId}`);
	}
	return row;
}

function parseUserFromQuery(db, query, agentAuth = null) {
	const userId = parseUserId(query.get("user") ?? undefined);
	assertAgentUserAllowed(agentAuth, userId);
	return requireUser(db, userId).id;
}

function parseUserFromBody(db, body, agentAuth = null) {
	const userId = parseUserId(body.user);
	assertAgentUserAllowed(agentAuth, userId);
	return requireUser(db, userId).id;
}

function validateStringArray(value, field) {
	if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
		throw badRequest(`${field} must be an array of strings`);
	}
	return value;
}

function validateBoxEntries(value) {
	if (!Array.isArray(value)) {
		throw badRequest("entries must be an array of {id, data}");
	}
	for (const entry of value) {
		if (
			entry === null ||
			typeof entry !== "object" ||
			typeof entry.id !== "string" ||
			entry.id === "" ||
			typeof entry.data !== "string"
		) {
			throw badRequest("entries must be an array of {id, data} strings");
		}
	}
	return value;
}

function validateKvKey(key) {
	if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
		throw badRequest("key must be a non-empty string");
	}
	return key;
}

function validateKvEntries(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw badRequest("entries must be an object of key: value|null");
	}
	const entries = Object.entries(value);
	for (const [key, v] of entries) {
		validateKvKey(key);
		if (v === null || typeof v === "string") {
			continue;
		}
		// Conditional write: { value, baseVersion, clientUpdatedAt }.
		// The write is applied only when the server version still equals
		// baseVersion (or the client edit is newer than the server value),
		// so a stale device cannot overwrite newer settings.
		if (
			typeof v !== "object" ||
			Array.isArray(v) ||
			(v.value !== null && typeof v.value !== "string") ||
			!Number.isInteger(v.baseVersion) ||
			v.baseVersion < 0 ||
			(v.clientUpdatedAt !== undefined && typeof v.clientUpdatedAt !== "string")
		) {
			throw badRequest(
				"entries values must be strings, null, or {value, baseVersion}",
			);
		}
	}
	return entries;
}

// ---- audit log --------------------------------------------------------------

function summarizeIds(ids) {
	const summary = { count: ids.length, ids: ids.slice(0, MAX_LOG_IDS) };
	if (ids.length > MAX_LOG_IDS) {
		summary.truncated = true;
	}
	return summary;
}

function writeLog(db, actor, action, userId, detail) {
	db.prepare(
		"INSERT INTO agent_log (created_at, actor, action, user_id, detail) VALUES (?, ?, ?, ?, ?)",
	).run(
		new Date().toISOString(),
		actor,
		action,
		userId,
		JSON.stringify(detail),
	);
}

// ---- box store --------------------------------------------------------------

function getBox(db, userId, { withUpdatedAt }) {
	const rows = db
		.prepare(
			`SELECT id, data, updated_at FROM box_items
			 WHERE user_id = ? AND deleted_at IS NULL
			 ORDER BY sort_order ASC, rowid ASC`,
		)
		.all(userId);
	const state = db
		.prepare("SELECT initialized, version FROM box_state WHERE user_id = ?")
		.get(userId);
	const initialized = state !== undefined && state.initialized !== 0;
	const version = state === undefined ? 0 : Number(state.version);
	const items = rows.map((row) =>
		withUpdatedAt
			? { id: row.id, data: row.data, updatedAt: row.updated_at }
			: { id: row.id, data: row.data },
	);
	return { items, needsInit: !initialized && items.length === 0, version };
}

function bumpBoxState(db, userId) {
	db.prepare(
		`INSERT INTO box_state (user_id, initialized, version) VALUES (?, 1, 1)
		 ON CONFLICT(user_id) DO UPDATE
		 SET initialized = 1, version = version + 1`,
	).run(userId);
}

function createBoxItems(db, actor, userId, data) {
	return withTransaction(db, () => {
		const row = db
			.prepare(
				"SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM box_items WHERE user_id = ?",
			)
			.get(userId);
		let nextOrder = Number(row.max_order) + 1;
		const insert = db.prepare(
			`INSERT INTO box_items (id, user_id, data, sort_order, updated_at, deleted_at)
			 VALUES (?, ?, ?, ?, ?, NULL)`,
		);
		const now = new Date().toISOString();
		const ids = [];
		for (const item of data) {
			const id = randomUUID();
			insert.run(id, userId, item, nextOrder, now);
			nextOrder += 1;
			ids.push(id);
		}
		// Even an empty POST marks the box initialized: that is how a client
		// whose local box is empty claims the server box on first sync.
		bumpBoxState(db, userId);
		writeLog(db, actor, "box.create", userId, summarizeIds(ids));
		return ids;
	});
}

function updateBoxItems(db, actor, userId, entries) {
	if (entries.length === 0) {
		return;
	}
	withTransaction(db, () => {
		const select = db.prepare(
			"SELECT id FROM box_items WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
		);
		for (const entry of entries) {
			if (!select.get(entry.id, userId)) {
				throw notFound(`box item not found: ${entry.id}`);
			}
		}
		const update = db.prepare(
			"UPDATE box_items SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?",
		);
		const now = new Date().toISOString();
		for (const entry of entries) {
			update.run(entry.data, now, entry.id, userId);
		}
		bumpBoxState(db, userId);
		writeLog(
			db,
			actor,
			"box.update",
			userId,
			summarizeIds(entries.map((entry) => entry.id)),
		);
	});
}

function deleteBoxItems(db, actor, userId, ids) {
	return withTransaction(db, () => {
		const update = db.prepare(
			`UPDATE box_items SET deleted_at = ?
			 WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
		);
		const now = new Date().toISOString();
		const deletedIds = [];
		for (const id of ids) {
			const result = update.run(now, id, userId);
			if (Number(result.changes) > 0) {
				deletedIds.push(id);
			}
		}
		if (deletedIds.length > 0) {
			bumpBoxState(db, userId);
			writeLog(db, actor, "box.delete", userId, summarizeIds(deletedIds));
		}
		return deletedIds.length;
	});
}

// ---- kv store ---------------------------------------------------------------

function getAllKv(db, userId) {
	const rows = db
		.prepare(
			"SELECT key, value, version, updated_at FROM kv_store WHERE user_id = ?",
		)
		.all(userId);
	const entries = {};
	const meta = {};
	for (const row of rows) {
		entries[row.key] = row.value;
		meta[row.key] = {
			version: Number(row.version),
			updatedAt: row.updated_at,
		};
	}
	return { entries, meta, initialized: rows.length > 0 };
}

function upsertKv(db, userId, key, value) {
	if (value === null) {
		db.prepare("DELETE FROM kv_store WHERE user_id = ? AND key = ?").run(
			userId,
			key,
		);
		return;
	}
	db.prepare(
		`INSERT INTO kv_store (user_id, key, value, version, updated_at)
		 VALUES (?, ?, ?, 1, ?)
		 ON CONFLICT(user_id, key) DO UPDATE
		 SET value = excluded.value,
		     version = kv_store.version + 1,
		     updated_at = excluded.updated_at`,
	).run(userId, key, value, new Date().toISOString());
}

function putKvEntries(db, actor, userId, entries) {
	const applied = {};
	const conflicts = [];
	if (entries.length === 0) {
		return { applied, conflicts };
	}
	withTransaction(db, () => {
		const appliedKeys = [];
		for (const [key, entry] of entries) {
			const conditional =
				entry !== null && typeof entry === "object" ? entry : null;
			const value = conditional ? conditional.value : entry;
			if (conditional) {
				const current = getKvKey(db, userId, key);
				const clientNewer =
					typeof conditional.clientUpdatedAt === "string" &&
					current.updatedAt !== null &&
					conditional.clientUpdatedAt > current.updatedAt;
				if (current.version !== conditional.baseVersion && !clientNewer) {
					// The server value moved on since this device loaded it:
					// keep the newer server value and report the conflict
					// instead of silently overwriting it with a stale edit.
					conflicts.push(current);
					continue;
				}
			}
			upsertKv(db, userId, key, value);
			appliedKeys.push(key);
			const after = getKvKey(db, userId, key);
			applied[key] = {
				version: after.version,
				updatedAt: after.updatedAt,
			};
		}
		if (appliedKeys.length > 0) {
			writeLog(db, actor, "kv.put", userId, { keys: appliedKeys });
		}
		if (conflicts.length > 0) {
			writeLog(db, actor, "kv.conflict", userId, {
				keys: conflicts.map((c) => c.key),
			});
		}
	});
	return { applied, conflicts };
}

function getKvKey(db, userId, key) {
	const row = db
		.prepare(
			"SELECT value, version, updated_at FROM kv_store WHERE user_id = ? AND key = ?",
		)
		.get(userId, key);
	if (!row) {
		return { key, value: null, version: 0, updatedAt: null };
	}
	return {
		key,
		value: row.value,
		version: Number(row.version),
		updatedAt: row.updated_at,
	};
}

function putKvKey(db, actor, userId, key, value) {
	return withTransaction(db, () => {
		upsertKv(db, userId, key, value);
		writeLog(db, actor, "kv.put", userId, { key, deleted: value === null });
		return getKvKey(db, userId, key);
	});
}

// ---- agent auth ---------------------------------------------------------------

/**
 * 環境変数からユーザー別のエージェントトークン（AGENT_TOKEN_USER_<id>）を抽出する。
 */
export function readAgentUserTokens(env = process.env) {
	const tokens = {};
	for (const [key, value] of Object.entries(env)) {
		const match = /^AGENT_TOKEN_USER_([1-9][0-9]*)$/.exec(key);
		if (!match || typeof value !== "string" || value === "") {
			continue;
		}
		tokens[Number(match[1])] = value;
	}
	return tokens;
}

/**
 * 共通トークンとユーザー別トークンを検証・正規化し、認証テーブルを生成する。
 */
function normalizeAgentTokens(agentToken, agentUserTokens) {
	const entries = [];
	const seen = new Set();

	const register = (token, userId) => {
		if (typeof token !== "string" || token === "") {
			return;
		}
		if (seen.has(token)) {
			throw new Error("duplicate agent token is not allowed");
		}
		seen.add(token);
		entries.push({ token, userId });
	};

	register(agentToken, null);
	if (agentUserTokens && typeof agentUserTokens === "object") {
		for (const [rawUserId, token] of Object.entries(agentUserTokens)) {
			if (typeof token !== "string" || token === "") {
				continue;
			}
			if (!/^[1-9][0-9]*$/.test(rawUserId)) {
				throw new Error(`invalid agent user token key: ${rawUserId}`);
			}
			register(token, Number(rawUserId));
		}
	}

	return entries;
}

function tokenEquals(candidate, expected) {
	const a = Buffer.from(candidate);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * エージェント API の Bearer トークンを検証し、許可されたスコープを返す。
 */
function requireAgentAuth(req, agentTokens) {
	if (agentTokens.length === 0) {
		throw new HttpError(503, "agent API is not configured");
	}
	const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
	if (!match) {
		throw new HttpError(401, "unauthorized");
	}
	const candidate = match[1];
	let matched = null;
	for (const entry of agentTokens) {
		if (tokenEquals(candidate, entry.token)) {
			matched = entry;
		}
	}
	if (!matched) {
		throw new HttpError(401, "unauthorized");
	}
	return { userId: matched.userId };
}

/**
 * ユーザー限定トークンが別ユーザーへアクセスしようとした場合に 403 を送出する。
 */
function assertAgentUserAllowed(agentAuth, userId) {
	if (agentAuth && agentAuth.userId !== null && agentAuth.userId !== userId) {
		throw new HttpError(403, "forbidden");
	}
}

// ---- routing ------------------------------------------------------------------

function defineRoutes(db) {
	const boxCreate =
		(actor) =>
		async ({ req, agentAuth }) => {
			const body = await readJsonBody(req);
			const userId = parseUserFromBody(db, body, agentAuth);
			const data = validateStringArray(body.data, "data");
			return {
				status: 200,
				body: { ids: createBoxItems(db, actor, userId, data) },
			};
		};
	const boxUpdate =
		(actor) =>
		async ({ req, agentAuth }) => {
			const body = await readJsonBody(req);
			const userId = parseUserFromBody(db, body, agentAuth);
			const entries = validateBoxEntries(body.entries);
			updateBoxItems(db, actor, userId, entries);
			return { status: 200, body: { ok: true } };
		};
	const boxDelete =
		(actor) =>
		async ({ req, agentAuth }) => {
			const body = await readJsonBody(req);
			const userId = parseUserFromBody(db, body, agentAuth);
			const ids = validateStringArray(body.ids, "ids");
			const deleted = deleteBoxItems(db, actor, userId, ids);
			return { status: 200, body: { ok: true, deleted } };
		};

	return [
		{
			method: "GET",
			segments: ["api", "health"],
			handler: () => ({ status: 200, body: { ok: true } }),
		},
		{
			method: "GET",
			segments: ["api", "users"],
			handler: () => {
				const users = db
					.prepare("SELECT id, name FROM users ORDER BY id ASC")
					.all()
					.map((row) => ({ id: Number(row.id), name: row.name }));
				return { status: 200, body: { users } };
			},
		},
		{
			method: "PUT",
			segments: ["api", "users", ":id"],
			handler: async ({ req, params }) => {
				const userId = parseUserId(params.id);
				requireUser(db, userId);
				const body = await readJsonBody(req);
				if (
					typeof body.name !== "string" ||
					body.name.trim() === "" ||
					body.name.trim().length > MAX_NAME_LENGTH
				) {
					throw badRequest("name must be a non-empty string");
				}
				const name = body.name.trim();
				withTransaction(db, () => {
					db.prepare("UPDATE users SET name = ? WHERE id = ?").run(
						name,
						userId,
					);
					writeLog(db, "user", "user.rename", userId, { name });
				});
				return { status: 200, body: { id: userId, name } };
			},
		},
		{
			method: "GET",
			segments: ["api", "box"],
			handler: ({ query }) => {
				const userId = parseUserFromQuery(db, query);
				return {
					status: 200,
					body: getBox(db, userId, { withUpdatedAt: false }),
				};
			},
		},
		{
			method: "POST",
			segments: ["api", "box", "items"],
			handler: boxCreate("user"),
		},
		{
			method: "PUT",
			segments: ["api", "box", "items"],
			handler: boxUpdate("user"),
		},
		{
			method: "DELETE",
			segments: ["api", "box", "items"],
			handler: boxDelete("user"),
		},
		{
			method: "GET",
			segments: ["api", "kv"],
			handler: ({ query }) => {
				const userId = parseUserFromQuery(db, query);
				return { status: 200, body: getAllKv(db, userId) };
			},
		},
		{
			method: "PUT",
			segments: ["api", "kv"],
			handler: async ({ req }) => {
				const body = await readJsonBody(req);
				const userId = parseUserFromBody(db, body);
				const entries = validateKvEntries(body.entries);
				const { applied, conflicts } = putKvEntries(
					db,
					"user",
					userId,
					entries,
				);
				return {
					status: 200,
					body: { ok: conflicts.length === 0, applied, conflicts },
				};
			},
		},
		// Agent API (Bearer auth is checked before routing).
		{
			method: "GET",
			segments: ["api", "agent", "box", "items"],
			handler: ({ query, agentAuth }) => {
				const userId = parseUserFromQuery(db, query, agentAuth);
				return {
					status: 200,
					body: getBox(db, userId, { withUpdatedAt: true }),
				};
			},
		},
		{
			method: "POST",
			segments: ["api", "agent", "box", "items"],
			handler: boxCreate("agent"),
		},
		{
			method: "PUT",
			segments: ["api", "agent", "box", "items"],
			handler: boxUpdate("agent"),
		},
		{
			method: "DELETE",
			segments: ["api", "agent", "box", "items"],
			handler: boxDelete("agent"),
		},
		{
			method: "GET",
			segments: ["api", "agent", "kv", ":key"],
			handler: ({ params, query, agentAuth }) => {
				const userId = parseUserFromQuery(db, query, agentAuth);
				const key = validateKvKey(params.key);
				return { status: 200, body: getKvKey(db, userId, key) };
			},
		},
		{
			method: "PUT",
			segments: ["api", "agent", "kv", ":key"],
			handler: async ({ req, params, agentAuth }) => {
				const body = await readJsonBody(req);
				const userId = parseUserFromBody(db, body, agentAuth);
				const key = validateKvKey(params.key);
				if (
					!("value" in body) ||
					(body.value !== null && typeof body.value !== "string")
				) {
					throw badRequest("value must be a string or null");
				}
				if (body.baseVersion !== undefined) {
					if (!Number.isInteger(body.baseVersion) || body.baseVersion < 0) {
						throw badRequest("baseVersion must be a non-negative integer");
					}
					const current = getKvKey(db, userId, key);
					if (current.version !== body.baseVersion) {
						return {
							status: 409,
							body: { error: "version conflict", current },
						};
					}
				}
				return {
					status: 200,
					body: putKvKey(db, "agent", userId, key, body.value),
				};
			},
		},
		{
			method: "GET",
			segments: ["api", "agent", "log"],
			handler: ({ query, agentAuth }) => {
				const rawLimit = query.get("limit");
				let limit = DEFAULT_LOG_LIMIT;
				if (rawLimit !== null) {
					if (!/^[0-9]+$/.test(rawLimit)) {
						throw badRequest("limit must be a positive integer");
					}
					limit = Math.min(Math.max(Number(rawLimit), 1), MAX_LOG_LIMIT);
				}
				let filterUserId = agentAuth?.userId ?? null;
				if (query.has("user")) {
					filterUserId = parseUserFromQuery(db, query, agentAuth);
				}
				const rows =
					filterUserId === null
						? db
								.prepare(
									`SELECT id, created_at, actor, action, user_id, detail
									 FROM agent_log ORDER BY id DESC LIMIT ?`,
								)
								.all(limit)
						: db
								.prepare(
									`SELECT id, created_at, actor, action, user_id, detail
									 FROM agent_log WHERE user_id = ? ORDER BY id DESC LIMIT ?`,
								)
								.all(filterUserId, limit);
				const log = rows.map((row) => {
					let detail;
					try {
						detail = JSON.parse(row.detail);
					} catch {
						detail = row.detail;
					}
					return {
						id: Number(row.id),
						createdAt: row.created_at,
						actor: row.actor,
						action: row.action,
						userId: row.user_id === null ? null : Number(row.user_id),
						detail,
					};
				});
				return { status: 200, body: { log } };
			},
		},
	];
}

function matchSegments(pattern, segments) {
	if (pattern.length !== segments.length) {
		return null;
	}
	const params = {};
	for (let i = 0; i < pattern.length; i += 1) {
		if (pattern[i].startsWith(":")) {
			params[pattern[i].slice(1)] = segments[i];
		} else if (pattern[i] !== segments[i]) {
			return null;
		}
	}
	return params;
}

async function handleRequest(routes, agentTokens, req, res) {
	try {
		if (req.method === "OPTIONS") {
			res.writeHead(204, { ...CORS_HEADERS, "Content-Length": "0" });
			res.end();
			return;
		}
		const url = new URL(req.url ?? "/", "http://localhost");
		let segments;
		try {
			segments = url.pathname
				.split("/")
				.filter((segment) => segment !== "")
				.map((segment) => decodeURIComponent(segment));
		} catch {
			throw badRequest("invalid path encoding");
		}
		let agentAuth = null;
		if (segments[0] === "api" && segments[1] === "agent") {
			agentAuth = requireAgentAuth(req, agentTokens);
		}
		const pathMatches = [];
		for (const route of routes) {
			const params = matchSegments(route.segments, segments);
			if (params !== null) {
				pathMatches.push({ route, params });
			}
		}
		if (pathMatches.length === 0) {
			throw notFound("not found");
		}
		const matched = pathMatches.find(
			({ route }) => route.method === req.method,
		);
		if (!matched) {
			const allow = pathMatches.map(({ route }) => route.method).join(", ");
			sendJson(res, 405, { error: "method not allowed" }, { Allow: allow });
			return;
		}
		const result = await matched.route.handler({
			req,
			params: matched.params,
			query: url.searchParams,
			agentAuth,
		});
		sendJson(res, result.status, result.body);
	} catch (error) {
		if (error instanceof HttpError) {
			sendJson(res, error.status, { error: error.message });
		} else {
			console.error(error);
			sendJson(res, 500, { error: "internal server error" });
		}
	}
}

/**
 * HTTP サーバーを生成する（listen は呼び出し側で行う）。
 * agentToken は全ユーザー共通、agentUserTokens はユーザー ID ごとの限定トークンを指定する。
 * いずれも未設定の場合、エージェント API は 503 を返す。
 */
export function createApp({
	dbPath = ":memory:",
	agentToken = "",
	agentUserTokens = {},
} = {}) {
	const agentTokens = normalizeAgentTokens(agentToken, agentUserTokens);
	const db = openDatabase(dbPath);
	const routes = defineRoutes(db);
	const server = createHttpServer((req, res) => {
		handleRequest(routes, agentTokens, req, res);
	});
	const close = () =>
		new Promise((resolve) => {
			if (!server.listening) {
				db.close();
				resolve();
				return;
			}
			server.close(() => {
				db.close();
				resolve();
			});
			server.closeIdleConnections();
		});
	return { server, db, close };
}
