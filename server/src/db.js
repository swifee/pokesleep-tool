import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS box_items (
	id TEXT PRIMARY KEY,
	user_id INTEGER NOT NULL,
	data TEXT NOT NULL,
	sort_order INTEGER NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_box_items_user
	ON box_items (user_id, deleted_at, sort_order);
CREATE TABLE IF NOT EXISTS box_state (
	user_id INTEGER PRIMARY KEY,
	initialized INTEGER NOT NULL DEFAULT 0,
	version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kv_store (
	user_id INTEGER NOT NULL,
	key TEXT NOT NULL,
	value TEXT NOT NULL,
	version INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS agent_log (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	created_at TEXT NOT NULL,
	actor TEXT NOT NULL,
	action TEXT NOT NULL,
	user_id INTEGER,
	detail TEXT NOT NULL
);
`;

/**
 * Open (creating if needed) the SQLite database at dbPath and make sure the
 * schema and the two seed users exist. Pass ":memory:" for an ephemeral DB.
 */
export function openDatabase(dbPath) {
	if (dbPath !== ":memory:") {
		mkdirSync(dirname(dbPath), { recursive: true });
	}
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL");
	db.exec("PRAGMA busy_timeout = 5000");
	db.exec("PRAGMA foreign_keys = ON");
	db.exec(SCHEMA);
	// Seed the two family users; INSERT OR IGNORE keeps renamed names intact
	// across restarts.
	db.exec(
		"INSERT OR IGNORE INTO users (id, name) VALUES (1, 'ユーザー1'), (2, 'ユーザー2')",
	);
	db.exec(
		"INSERT OR IGNORE INTO box_state (user_id, initialized, version) VALUES (1, 0, 0), (2, 0, 0)",
	);
	return db;
}

/** Run fn inside a write transaction; roll back if it throws. */
export function withTransaction(db, fn) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
