// API tests for the pokesleep-tool server (node:test).
// This file is intentionally not named *.test.js so the repository root
// vitest run does not pick it up; `node --test test/` runs everything
// under a test/ directory.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp, readAgentUserTokens } from "../src/app.js";

const AGENT_TOKEN = "test-agent-token";
const agentHeaders = { Authorization: `Bearer ${AGENT_TOKEN}` };

async function listen(app) {
	await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${app.server.address().port}`;
}

async function request(base, method, path, options = {}) {
	const { body, rawBody, headers = {} } = options;
	const init = { method, headers: { ...headers } };
	if (rawBody !== undefined) {
		init.body = rawBody;
		init.headers["Content-Type"] = "application/json";
	} else if (body !== undefined) {
		init.body = JSON.stringify(body);
		init.headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`${base}${path}`, init);
	const text = await res.text();
	let json = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = null;
	}
	return { status: res.status, json, headers: res.headers };
}

let app;
let base;
let firstId;
let secondId;

before(async () => {
	app = createApp({ dbPath: ":memory:", agentToken: AGENT_TOKEN });
	base = await listen(app);
});

after(async () => {
	await app.close();
});

test("health", async () => {
	const res = await request(base, "GET", "/api/health");
	assert.equal(res.status, 200);
	assert.deepEqual(res.json, { ok: true });
});

test("users are seeded and can be renamed", async () => {
	const list = await request(base, "GET", "/api/users");
	assert.equal(list.status, 200);
	assert.deepEqual(list.json.users, [
		{ id: 1, name: "A" },
		{ id: 2, name: "M" },
	]);

	const renamed = await request(base, "PUT", "/api/users/1", {
		body: { name: "たろう" },
	});
	assert.equal(renamed.status, 200);
	assert.deepEqual(renamed.json, { id: 1, name: "たろう" });

	const unknown = await request(base, "PUT", "/api/users/99", {
		body: { name: "x" },
	});
	assert.equal(unknown.status, 404);

	const empty = await request(base, "PUT", "/api/users/1", {
		body: { name: "  " },
	});
	assert.equal(empty.status, 400);
});

test("box starts with needsInit and POST initializes it", async () => {
	const before1 = await request(base, "GET", "/api/box?user=1");
	assert.equal(before1.status, 200);
	assert.deepEqual(before1.json, { items: [], needsInit: true, version: 0 });

	const created = await request(base, "POST", "/api/box/items", {
		body: { user: 1, data: ["pokemon-a", "pokemon-b"] },
	});
	assert.equal(created.status, 200);
	assert.equal(created.json.ids.length, 2);
	[firstId, secondId] = created.json.ids;

	const after1 = await request(base, "GET", "/api/box?user=1");
	assert.equal(after1.json.needsInit, false);
	assert.deepEqual(after1.json.items, [
		{ id: firstId, data: "pokemon-a" },
		{ id: secondId, data: "pokemon-b" },
	]);

	// The other user is untouched.
	const user2 = await request(base, "GET", "/api/box?user=2");
	assert.deepEqual(user2.json, { items: [], needsInit: true, version: 0 });
});

test("empty POST marks the box initialized", async () => {
	const created = await request(base, "POST", "/api/box/items", {
		body: { user: 2, data: [] },
	});
	assert.equal(created.status, 200);
	assert.deepEqual(created.json.ids, []);

	const box = await request(base, "GET", "/api/box?user=2");
	assert.deepEqual(box.json, { items: [], needsInit: false, version: 1 });
});

test("box update, and unknown id rejects the whole update", async () => {
	const updated = await request(base, "PUT", "/api/box/items", {
		body: { user: 1, entries: [{ id: firstId, data: "pokemon-a2" }] },
	});
	assert.equal(updated.status, 200);

	const rejected = await request(base, "PUT", "/api/box/items", {
		body: {
			user: 1,
			entries: [
				{ id: secondId, data: "should-not-apply" },
				{ id: "no-such-id", data: "x" },
			],
		},
	});
	assert.equal(rejected.status, 404);

	const box = await request(base, "GET", "/api/box?user=1");
	assert.deepEqual(box.json.items, [
		{ id: firstId, data: "pokemon-a2" },
		{ id: secondId, data: "pokemon-b" },
	]);

	// An id belonging to another user is also "not found".
	const crossUser = await request(base, "PUT", "/api/box/items", {
		body: { user: 2, entries: [{ id: firstId, data: "x" }] },
	});
	assert.equal(crossUser.status, 404);
});

test("box delete is logical and ignores unknown ids", async () => {
	const deleted = await request(base, "DELETE", "/api/box/items", {
		body: { user: 1, ids: [secondId, "no-such-id"] },
	});
	assert.equal(deleted.status, 200);
	assert.equal(deleted.json.deleted, 1);

	const box = await request(base, "GET", "/api/box?user=1");
	assert.deepEqual(box.json.items, [{ id: firstId, data: "pokemon-a2" }]);
	assert.equal(box.json.needsInit, false);

	// A deleted item can no longer be updated.
	const updateDeleted = await request(base, "PUT", "/api/box/items", {
		body: { user: 1, entries: [{ id: secondId, data: "x" }] },
	});
	assert.equal(updateDeleted.status, 404);
});

test("kv put/get/delete and initialized flag", async () => {
	const initial = await request(base, "GET", "/api/kv?user=1");
	assert.deepEqual(initial.json, { entries: {}, meta: {}, initialized: false });

	const put = await request(base, "PUT", "/api/kv", {
		body: { user: 1, entries: { timeline: "settings-1", memo: "hello" } },
	});
	assert.equal(put.status, 200);

	const afterPut = await request(base, "GET", "/api/kv?user=1");
	assert.deepEqual(afterPut.json.entries, {
		timeline: "settings-1",
		memo: "hello",
	});
	assert.equal(afterPut.json.initialized, true);
	assert.equal(afterPut.json.meta.timeline.version, 1);
	assert.equal(typeof afterPut.json.meta.timeline.updatedAt, "string");

	const remove = await request(base, "PUT", "/api/kv", {
		body: { user: 1, entries: { memo: null, timeline: null } },
	});
	assert.equal(remove.status, 200);

	const afterRemove = await request(base, "GET", "/api/kv?user=1");
	assert.deepEqual(afterRemove.json, {
		entries: {},
		meta: {},
		initialized: false,
	});
});

test("conditional kv write rejects stale baseVersion", async () => {
	// Server value at version 1.
	await request(base, "PUT", "/api/kv", {
		body: { user: 1, entries: { guard: "server-v1" } },
	});
	// A stale device that last saw version 0 tries to overwrite with an
	// older edit: rejected as a conflict, server value kept.
	const stale = await request(base, "PUT", "/api/kv", {
		body: {
			user: 1,
			entries: {
				guard: {
					value: "stale-local",
					baseVersion: 0,
					clientUpdatedAt: "2000-01-01T00:00:00.000Z",
				},
			},
		},
	});
	assert.equal(stale.status, 200);
	assert.equal(stale.json.ok, false);
	assert.equal(stale.json.conflicts.length, 1);
	assert.equal(stale.json.conflicts[0].value, "server-v1");
	const afterStale = await request(base, "GET", "/api/kv?user=1");
	assert.equal(afterStale.json.entries.guard, "server-v1");

	// Matching baseVersion applies.
	const fresh = await request(base, "PUT", "/api/kv", {
		body: {
			user: 1,
			entries: {
				guard: {
					value: "server-v2",
					baseVersion: 1,
					clientUpdatedAt: new Date().toISOString(),
				},
			},
		},
	});
	assert.equal(fresh.json.ok, true);
	assert.equal(fresh.json.applied.guard.version, 2);

	// A newer client edit timestamp does not win with a stale
	// baseVersion: a page left open can stamp stale content as a fresh
	// edit, so the server value always wins on version mismatch.
	const newer = await request(base, "PUT", "/api/kv", {
		body: {
			user: 1,
			entries: {
				guard: {
					value: "newer-local",
					baseVersion: 1,
					clientUpdatedAt: "2999-01-01T00:00:00.000Z",
				},
			},
		},
	});
	assert.equal(newer.json.ok, false);
	assert.equal(newer.json.conflicts.length, 1);
	assert.equal(newer.json.conflicts[0].value, "server-v2");
	const afterNewer = await request(base, "GET", "/api/kv?user=1");
	assert.equal(afterNewer.json.entries.guard, "server-v2");

	// Agent API: baseVersion mismatch is a 409, even with a newer
	// client edit timestamp.
	const agentConflict = await request(
		base,
		"PUT",
		"/api/agent/kv/guard?user=1",
		{
			headers: agentHeaders,
			body: {
				user: 1,
				value: "agent-stale",
				baseVersion: 1,
				clientUpdatedAt: "2999-01-01T00:00:00.000Z",
			},
		},
	);
	assert.equal(agentConflict.status, 409);
	assert.equal(agentConflict.json.current.value, "server-v2");

	// Agent API: matching baseVersion applies.
	const agentFresh = await request(base, "PUT", "/api/agent/kv/guard?user=1", {
		headers: agentHeaders,
		body: { user: 1, value: "agent-v3", baseVersion: 2 },
	});
	assert.equal(agentFresh.status, 200);
	assert.equal(agentFresh.json.value, "agent-v3");
	assert.equal(agentFresh.json.version, 3);
});

test("validation errors", async () => {
	assert.equal((await request(base, "GET", "/api/box")).status, 400);
	assert.equal((await request(base, "GET", "/api/box?user=abc")).status, 400);
	assert.equal((await request(base, "GET", "/api/box?user=99")).status, 404);

	const badData = await request(base, "POST", "/api/box/items", {
		body: { user: 1, data: [123] },
	});
	assert.equal(badData.status, 400);

	const badJson = await request(base, "POST", "/api/box/items", {
		rawBody: "{not json",
	});
	assert.equal(badJson.status, 400);

	const tooLarge = await request(base, "POST", "/api/box/items", {
		body: { user: 1, data: ["x".repeat(1024 * 1024)] },
	});
	assert.equal(tooLarge.status, 413);

	assert.equal((await request(base, "GET", "/api/nope")).status, 404);
	assert.equal((await request(base, "POST", "/api/users")).status, 405);
});

test("CORS preflight", async () => {
	const res = await request(base, "OPTIONS", "/api/box", {
		headers: { Origin: "http://example.invalid" },
	});
	assert.equal(res.status, 204);
	assert.equal(res.headers.get("access-control-allow-origin"), "*");
	assert.match(res.headers.get("access-control-allow-methods"), /DELETE/);
});

test("agent API requires a bearer token", async () => {
	const noToken = await request(base, "GET", "/api/agent/box/items?user=1");
	assert.equal(noToken.status, 401);

	const wrongToken = await request(base, "GET", "/api/agent/box/items?user=1", {
		headers: { Authorization: "Bearer wrong" },
	});
	assert.equal(wrongToken.status, 401);

	const ok = await request(base, "GET", "/api/agent/box/items?user=1", {
		headers: agentHeaders,
	});
	assert.equal(ok.status, 200);
	assert.equal(ok.json.needsInit, false);
	assert.equal(ok.json.items.length, 1);
	assert.equal(ok.json.items[0].id, firstId);
	assert.equal(typeof ok.json.items[0].updatedAt, "string");
});

test("agent box and kv writes", async () => {
	const created = await request(base, "POST", "/api/agent/box/items", {
		body: { user: 1, data: ["agent-added"] },
		headers: agentHeaders,
	});
	assert.equal(created.status, 200);
	const [agentId] = created.json.ids;

	const updated = await request(base, "PUT", "/api/agent/box/items", {
		body: { user: 1, entries: [{ id: agentId, data: "agent-updated" }] },
		headers: agentHeaders,
	});
	assert.equal(updated.status, 200);

	const box = await request(base, "GET", "/api/box?user=1");
	assert.deepEqual(
		box.json.items.map((item) => item.data),
		["pokemon-a2", "agent-updated"],
	);

	const deleted = await request(base, "DELETE", "/api/agent/box/items", {
		body: { user: 1, ids: [agentId] },
		headers: agentHeaders,
	});
	assert.equal(deleted.json.deleted, 1);

	// kv: put, get (version increments), delete. Keys may contain slashes
	// when URL-encoded.
	const keyPath = "/api/agent/kv/team%2Fsettings";
	const missing = await request(base, "GET", `${keyPath}?user=1`, {
		headers: agentHeaders,
	});
	assert.deepEqual(missing.json, {
		key: "team/settings",
		value: null,
		version: 0,
		updatedAt: null,
	});

	const put1 = await request(base, "PUT", keyPath, {
		body: { user: 1, value: "v1" },
		headers: agentHeaders,
	});
	assert.equal(put1.json.value, "v1");
	assert.equal(put1.json.version, 1);

	const put2 = await request(base, "PUT", keyPath, {
		body: { user: 1, value: "v2" },
		headers: agentHeaders,
	});
	assert.equal(put2.json.version, 2);

	const got = await request(base, "GET", `${keyPath}?user=1`, {
		headers: agentHeaders,
	});
	assert.equal(got.json.value, "v2");
	assert.equal(got.json.version, 2);

	const removed = await request(base, "PUT", keyPath, {
		body: { user: 1, value: null },
		headers: agentHeaders,
	});
	assert.equal(removed.json.value, null);

	const afterRemove = await request(base, "GET", `${keyPath}?user=1`, {
		headers: agentHeaders,
	});
	assert.equal(afterRemove.json.value, null);
});

test("agent log records agent and user writes, newest first", async () => {
	const res = await request(base, "GET", "/api/agent/log?limit=100", {
		headers: agentHeaders,
	});
	assert.equal(res.status, 200);
	const { log } = res.json;
	assert.ok(log.length > 0);
	for (let i = 1; i < log.length; i += 1) {
		assert.ok(log[i - 1].id > log[i].id);
	}
	const agentActions = log
		.filter((entry) => entry.actor === "agent")
		.map((entry) => entry.action);
	assert.ok(agentActions.includes("box.create"));
	assert.ok(agentActions.includes("box.update"));
	assert.ok(agentActions.includes("box.delete"));
	assert.ok(agentActions.includes("kv.put"));

	const userActions = log
		.filter((entry) => entry.actor === "user")
		.map((entry) => entry.action);
	assert.ok(userActions.includes("user.rename"));
	assert.ok(userActions.includes("box.create"));
	assert.ok(userActions.includes("kv.put"));

	// detail is a parsed summary object, not the full data payload.
	const agentCreate = log.find(
		(entry) => entry.actor === "agent" && entry.action === "box.create",
	);
	assert.equal(agentCreate.detail.count, 1);
	assert.equal(agentCreate.userId, 1);

	const limited = await request(base, "GET", "/api/agent/log?limit=2", {
		headers: agentHeaders,
	});
	assert.equal(limited.json.log.length, 2);
	assert.equal(
		(
			await request(base, "GET", "/api/agent/log?limit=abc", {
				headers: agentHeaders,
			})
		).status,
		400,
	);
});

test("agent API returns 503 when no token is configured", async () => {
	const noTokenApp = createApp({ dbPath: ":memory:", agentToken: "" });
	const noTokenBase = await listen(noTokenApp);
	try {
		const res = await request(noTokenBase, "GET", "/api/agent/log", {
			headers: agentHeaders,
		});
		assert.equal(res.status, 503);
		const health = await request(noTokenBase, "GET", "/api/health");
		assert.equal(health.status, 200);
	} finally {
		await noTokenApp.close();
	}
});

test("data persists in a file database across restarts", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pokesleep-server-test-"));
	const dbPath = join(dir, "nested", "pokesleep.db");
	try {
		const first = createApp({ dbPath, agentToken: AGENT_TOKEN });
		const firstBase = await listen(first);
		await request(firstBase, "PUT", "/api/users/2", {
			body: { name: "はなこ" },
		});
		await request(firstBase, "POST", "/api/box/items", {
			body: { user: 2, data: ["persisted"] },
		});
		await first.close();

		const second = createApp({ dbPath, agentToken: AGENT_TOKEN });
		const secondBase = await listen(second);
		try {
			const users = await request(secondBase, "GET", "/api/users");
			// Seed insert must not overwrite the renamed user.
			assert.deepEqual(users.json.users[1], { id: 2, name: "はなこ" });
			const box = await request(secondBase, "GET", "/api/box?user=2");
			assert.equal(box.json.needsInit, false);
			assert.deepEqual(
				box.json.items.map((item) => item.data),
				["persisted"],
			);
		} finally {
			await second.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("per-user agent tokens isolate box, kv, and log access by user", async () => {
	const user1Headers = { Authorization: "Bearer token-user-1" };
	const user2Headers = { Authorization: "Bearer token-user-2" };
	const scopedApp = createApp({
		dbPath: ":memory:",
		agentUserTokens: { 1: "token-user-1", 2: "token-user-2" },
	});
	const scopedBase = await listen(scopedApp);
	try {
		// 各ユーザー専用トークンは自分のユーザーに対して読み書きできる
		const create1 = await request(scopedBase, "POST", "/api/agent/box/items", {
			headers: user1Headers,
			body: { user: 1, data: ["u1-poke"] },
		});
		assert.equal(create1.status, 200);
		const [u1ItemId] = create1.json.ids;

		const create2 = await request(scopedBase, "POST", "/api/agent/box/items", {
			headers: user2Headers,
			body: { user: 2, data: ["u2-poke"] },
		});
		assert.equal(create2.status, 200);
		const [u2ItemId] = create2.json.ids;

		const kv2Put = await request(scopedBase, "PUT", "/api/agent/kv/team", {
			headers: user2Headers,
			body: { user: 2, value: "u2-team" },
		});
		assert.equal(kv2Put.status, 200);
		const kv2Get = await request(
			scopedBase,
			"GET",
			"/api/agent/kv/team?user=2",
			{ headers: user2Headers },
		);
		assert.equal(kv2Get.status, 200);
		assert.equal(kv2Get.json.value, "u2-team");

		// user=2 トークンから user=1 / 存在しない user=99 への操作はすべて 403
		assert.equal(
			(
				await request(scopedBase, "GET", "/api/agent/box/items?user=1", {
					headers: user2Headers,
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "GET", "/api/agent/box/items?user=99", {
					headers: user2Headers,
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "POST", "/api/agent/box/items", {
					headers: user2Headers,
					body: { user: 1, data: ["denied"] },
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "PUT", "/api/agent/box/items", {
					headers: user2Headers,
					body: { user: 1, entries: [{ id: u1ItemId, data: "denied" }] },
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "DELETE", "/api/agent/box/items", {
					headers: user2Headers,
					body: { user: 1, ids: [u1ItemId] },
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "GET", "/api/agent/kv/team?user=1", {
					headers: user2Headers,
				})
			).status,
			403,
		);
		assert.equal(
			(
				await request(scopedBase, "PUT", "/api/agent/kv/team", {
					headers: user2Headers,
					body: { user: 1, value: "denied" },
				})
			).status,
			403,
		);

		// user=1 トークンから user=2 への操作も 403
		assert.equal(
			(
				await request(scopedBase, "DELETE", "/api/agent/box/items", {
					headers: user1Headers,
					body: { user: 2, ids: [u2ItemId] },
				})
			).status,
			403,
		);

		// ログはトークンに紐づくユーザー分のみ返る。他ユーザー指定は 403
		const log2 = await request(scopedBase, "GET", "/api/agent/log?limit=50", {
			headers: user2Headers,
		});
		assert.equal(log2.status, 200);
		assert.ok(log2.json.log.length > 0);
		assert.ok(log2.json.log.every((entry) => entry.userId === 2));

		assert.equal(
			(
				await request(scopedBase, "GET", "/api/agent/log?user=1", {
					headers: user2Headers,
				})
			).status,
			403,
		);

		// 不正トークンは 401
		assert.equal(
			(
				await request(scopedBase, "GET", "/api/agent/box/items?user=2", {
					headers: { Authorization: "Bearer invalid-token" },
				})
			).status,
			401,
		);
	} finally {
		await scopedApp.close();
	}
});

test("global AGENT_TOKEN coexists with scoped user tokens", async () => {
	const adminHeaders = { Authorization: "Bearer admin-token" };
	const user2Headers = { Authorization: "Bearer scoped-user-2" };
	const mixedApp = createApp({
		dbPath: ":memory:",
		agentToken: "admin-token",
		agentUserTokens: { 2: "scoped-user-2" },
	});
	const mixedBase = await listen(mixedApp);
	try {
		assert.equal(
			(
				await request(mixedBase, "POST", "/api/agent/box/items", {
					headers: adminHeaders,
					body: { user: 1, data: ["from-admin-1"] },
				})
			).status,
			200,
		);
		assert.equal(
			(
				await request(mixedBase, "POST", "/api/agent/box/items", {
					headers: adminHeaders,
					body: { user: 2, data: ["from-admin-2"] },
				})
			).status,
			200,
		);

		// 共通トークンは両ユーザーのログを参照でき、?user= による絞り込みもできる
		const allLogs = await request(mixedBase, "GET", "/api/agent/log", {
			headers: adminHeaders,
		});
		assert.equal(allLogs.status, 200);
		const seenUsers = new Set(allLogs.json.log.map((e) => e.userId));
		assert.ok(seenUsers.has(1));
		assert.ok(seenUsers.has(2));

		const onlyUser1Logs = await request(
			mixedBase,
			"GET",
			"/api/agent/log?user=1",
			{ headers: adminHeaders },
		);
		assert.equal(onlyUser1Logs.status, 200);
		assert.ok(onlyUser1Logs.json.log.every((e) => e.userId === 1));

		// user=2 専用トークンは user=2 のみ許可・user=1 は 403
		assert.equal(
			(
				await request(mixedBase, "GET", "/api/agent/box/items?user=2", {
					headers: user2Headers,
				})
			).status,
			200,
		);
		assert.equal(
			(
				await request(mixedBase, "GET", "/api/agent/box/items?user=1", {
					headers: user2Headers,
				})
			).status,
			403,
		);
	} finally {
		await mixedApp.close();
	}
});

test("readAgentUserTokens parses env vars and duplicate tokens throw", () => {
	assert.deepEqual(
		readAgentUserTokens({
			AGENT_TOKEN: "global",
			AGENT_TOKEN_USER_1: "tok-1",
			AGENT_TOKEN_USER_2: "tok-2",
			AGENT_TOKEN_USER_3: "",
			AGENT_TOKEN_USER_0: "ignored",
			AGENT_TOKEN_USER_abc: "ignored",
			OTHER_VAR: "ignored",
		}),
		{ 1: "tok-1", 2: "tok-2" },
	);

	assert.throws(
		() =>
			createApp({
				dbPath: ":memory:",
				agentToken: "same-token",
				agentUserTokens: { 2: "same-token" },
			}),
		/duplicate agent token/,
	);

	assert.throws(
		() =>
			createApp({
				dbPath: ":memory:",
				agentUserTokens: { 1: "dup", 2: "dup" },
			}),
		/duplicate agent token/,
	);
});
