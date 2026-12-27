import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

export const DEFAULT_DB_DIR = path.join(os.homedir(), ".agent-bus");
export const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, "bus.db");

export function resolveDbPath(explicit?: string): string {
  const fromEnv = process.env.ABUS_DB_PATH?.trim();
  const resolved = explicit?.trim() || fromEnv || DEFAULT_DB_PATH;
  return path.resolve(resolved);
}

export function openDatabase(dbPath = resolveDbPath()): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 10000");
  db.pragma("foreign_keys = ON");
  db.pragma("temp_store = MEMORY");
  db.pragma("wal_autocheckpoint = 1000");

  migrate(db);
  return db;
}

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      name TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'agent',
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      workspace_path TEXT,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS state (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project, key)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project TEXT NOT NULL,
      from_agent TEXT NOT NULL,
      to_agent TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('handoff', 'question', 'decision', 'status', 'artifact')),
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      artifacts_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'done', 'failed')),
      reply_to TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_inbox
      ON messages (to_agent, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_thread
      ON messages (thread_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_project
      ON messages (project, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_type_status
      ON messages (type, status, created_at);
    CREATE TABLE IF NOT EXISTS wake_deliveries (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      target TEXT NOT NULL,
      outcome TEXT NOT NULL,
      delivered_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_wake_deliveries_target
      ON wake_deliveries (target, delivered_at);

    CREATE INDEX IF NOT EXISTS idx_state_project
      ON state (project, key);
  `);
}

export function journalMode(db: Database.Database): string {
  const mode = db.pragma("journal_mode", { simple: true });
  return String(mode);
}
