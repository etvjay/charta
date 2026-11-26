import { createRequire } from "node:module";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

export type SqliteDb = NodeDatabaseSync;

export function createDatabase(dbPath: string): SqliteDb {
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode = WAL;`);
  db.exec(`PRAGMA foreign_keys = ON;`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS deals (
      deal_id TEXT PRIMARY KEY,
      deal_id_bytes32 TEXT NOT NULL,
      originator_address TEXT NOT NULL,
      originator_qie_id TEXT NOT NULL,
      deal_root TEXT NOT NULL,
      total_amount_base_units TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deal_legs (
      deal_id TEXT NOT NULL,
      leg_index INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (deal_id, leg_index),
      FOREIGN KEY (deal_id) REFERENCES deals(deal_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      actor_address TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (actor_address, method, path, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS auth_nonces (
      actor_address TEXT NOT NULL,
      nonce TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (actor_address, nonce)
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      key_id TEXT PRIMARY KEY,
      key_hash TEXT UNIQUE NOT NULL,
      actor_address TEXT NOT NULL,
      qie_id TEXT NOT NULL,
      role TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhooks (
      webhook_id TEXT PRIMARY KEY,
      owner_address TEXT NOT NULL,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      events_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      webhook_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status_code INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      delivered INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS encrypted_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id_bytes32 TEXT NOT NULL,
      leg_index INTEGER NOT NULL,
      commitment TEXT NOT NULL,
      encrypted_note TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chain_sync_cursor (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_block INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id TEXT NOT NULL,
      actor_address TEXT NOT NULL,
      action TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS x402_payments (
      payment_ref TEXT PRIMARY KEY,
      payer_address TEXT NOT NULL,
      resource TEXT NOT NULL,
      amount_base_units TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS qie_businesses (
      qie_id TEXT PRIMARY KEY,
      actor_address TEXT NOT NULL,
      legal_name TEXT NOT NULL,
      jurisdiction TEXT NOT NULL,
      spending_pub_key TEXT NOT NULL,
      kyc_verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  return db;
}
