import type { DbClient, DbDialect } from "./client.js";

/**
 * Ordered, dialect-neutral schema migrations. Applied versions are recorded in schema_migrations.
 *
 * Rules:
 * - Types: TEXT, BIGINT (ids, timestamps, counters), INTEGER (small ints, booleans as 0/1).
 * - No AUTOINCREMENT, no INSERT OR IGNORE, no datetime('now'). Timestamps are ISO strings from JS.
 * - Auto-increment primary keys use the placeholder {{AUTO_ID_PK}}, rendered per dialect.
 * - Every statement must be idempotent (IF NOT EXISTS) so databases created by the earlier
 *   CREATE TABLE IF NOT EXISTS bootstrap are adopted without changes.
 */

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

const AUTO_ID_PLACEHOLDER = "{{AUTO_ID_PK}}";

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    statements: [
      `CREATE TABLE IF NOT EXISTS deals (
        deal_id TEXT PRIMARY KEY,
        deal_id_bytes32 TEXT NOT NULL,
        originator_address TEXT NOT NULL,
        originator_qie_id TEXT NOT NULL,
        deal_root TEXT NOT NULL,
        total_amount_base_units TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS deal_legs (
        deal_id TEXT NOT NULL,
        leg_index INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (deal_id, leg_index),
        FOREIGN KEY (deal_id) REFERENCES deals(deal_id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys (
        actor_address TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (actor_address, method, path, idempotency_key)
      )`,
      `CREATE TABLE IF NOT EXISTS auth_nonces (
        actor_address TEXT NOT NULL,
        nonce TEXT NOT NULL,
        created_at_ms BIGINT NOT NULL,
        PRIMARY KEY (actor_address, nonce)
      )`,
      `CREATE TABLE IF NOT EXISTS api_keys (
        key_id TEXT PRIMARY KEY,
        key_hash TEXT UNIQUE NOT NULL,
        actor_address TEXT NOT NULL,
        qie_id TEXT NOT NULL,
        role TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS webhooks (
        webhook_id TEXT PRIMARY KEY,
        owner_address TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        events_json TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id ${AUTO_ID_PLACEHOLDER},
        webhook_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status_code INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        delivered INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS encrypted_notes (
        id ${AUTO_ID_PLACEHOLDER},
        deal_id_bytes32 TEXT NOT NULL,
        leg_index INTEGER NOT NULL,
        commitment TEXT NOT NULL,
        encrypted_note TEXT NOT NULL,
        tx_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS chain_sync_cursor (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_block BIGINT NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS audit_events (
        id ${AUTO_ID_PLACEHOLDER},
        deal_id TEXT NOT NULL,
        actor_address TEXT NOT NULL,
        action TEXT NOT NULL,
        detail_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS x402_payments (
        payment_ref TEXT PRIMARY KEY,
        payer_address TEXT NOT NULL,
        resource TEXT NOT NULL,
        amount_base_units TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS qie_businesses (
        qie_id TEXT PRIMARY KEY,
        actor_address TEXT NOT NULL,
        legal_name TEXT NOT NULL,
        jurisdiction TEXT NOT NULL,
        spending_pub_key TEXT NOT NULL,
        kyc_verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    name: "service_indexes",
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_deals_created_at ON deals (created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_deals_status_created_at ON deals (status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_deals_bytes32_lower ON deals (LOWER(deal_id_bytes32))`,
      `CREATE INDEX IF NOT EXISTS idx_deals_originator_lower ON deals (LOWER(originator_address))`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_actor_lower ON api_keys (LOWER(actor_address))`,
      `CREATE INDEX IF NOT EXISTS idx_webhooks_owner_lower ON webhooks (LOWER(owner_address))`,
      `CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries (webhook_id)`,
      `CREATE INDEX IF NOT EXISTS idx_encrypted_notes_bytes32 ON encrypted_notes (deal_id_bytes32)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_events_deal ON audit_events (deal_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_nonces_created ON auth_nonces (created_at_ms)`,
    ],
  },
  {
    version: 3,
    name: "rate_limits",
    statements: [
      `CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT PRIMARY KEY,
        window_start_ms BIGINT NOT NULL,
        count BIGINT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits (window_start_ms)`,
    ],
  },
  {
    version: 4,
    name: "deal_salt_and_bytes32_unique",
    statements: [
      `ALTER TABLE deals ADD COLUMN deal_salt TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_bytes32_unique ON deals (deal_id_bytes32)`,
    ],
  },
  {
    version: 5,
    name: "x402_payment_reservations",
    statements: [
      `CREATE TABLE IF NOT EXISTS x402_payment_reservations (
        payment_ref TEXT PRIMARY KEY,
        payer_address TEXT NOT NULL,
        resource TEXT NOT NULL,
        amount_base_units TEXT NOT NULL,
        status TEXT NOT NULL,
        reservation_id TEXT NOT NULL,
        reserved_at_ms BIGINT NOT NULL
      )`,
      `INSERT INTO x402_payment_reservations (payment_ref, payer_address, resource, amount_base_units, status, reservation_id, reserved_at_ms)
        SELECT payment_ref, payer_address, resource, amount_base_units, 'CONSUMED', 'legacy', 0
        FROM x402_payments WHERE payment_ref IS NOT NULL
        ON CONFLICT (payment_ref) DO NOTHING`,
    ],
  },
  {
    version: 6,
    name: "relayer_gas_spend",
    statements: [
      `CREATE TABLE IF NOT EXISTS relayer_gas_spend (
        day TEXT PRIMARY KEY,
        gas_used BIGINT NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 7,
    name: "chain_sync_checkpoints_and_ledger",
    statements: [
      `CREATE TABLE IF NOT EXISTS chain_sync_checkpoints (
        block_number BIGINT PRIMARY KEY,
        block_hash TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS chain_event_ledger (
        event_key TEXT PRIMARY KEY,
        block_number BIGINT NOT NULL,
        kind TEXT NOT NULL,
        deal_id_bytes32 TEXT NOT NULL,
        leg_index INTEGER NOT NULL,
        detail_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chain_event_ledger_block ON chain_event_ledger (block_number)`,
    ],
  },
  {
    version: 8,
    name: "qie_business_operator_verification",
    statements: [
      // Existing names stay NULL, so each one is unverified until an operator verifies it.
      `ALTER TABLE qie_businesses ADD COLUMN operator_verified_at TEXT`,
    ],
  },
  {
    version: 9,
    name: "encrypted_notes_block_number",
    statements: [
      `ALTER TABLE encrypted_notes ADD COLUMN block_number BIGINT`,
      `CREATE INDEX IF NOT EXISTS idx_encrypted_notes_block ON encrypted_notes (block_number)`,
      // indexed_from_block is the first block the index holds completely. A database that already synced
      // starts after its checkpoint, because its older notes have no block number.
      `CREATE TABLE IF NOT EXISTS note_index_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        indexed_from_block BIGINT
      )`,
      `INSERT INTO note_index_state (id, indexed_from_block)
        SELECT 1, last_block + 1 FROM chain_sync_cursor WHERE id = 1 AND last_block > 0
        ON CONFLICT (id) DO NOTHING`,
    ],
  },
];

export function renderStatement(statement: string, dialect: DbDialect): string {
  const autoId =
    dialect === "postgres"
      ? "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY"
      : "INTEGER PRIMARY KEY";
  return statement.replaceAll(AUTO_ID_PLACEHOLDER, autoId);
}

/**
 * Applies every migration not yet recorded in schema_migrations, in one transaction.
 * Safe to call on every startup and from several processes: Postgres takes a transaction-scoped
 * advisory lock, and SQLite serializes writers with BEGIN IMMEDIATE.
 */
export async function runMigrations(db: DbClient): Promise<{ applied: number[] }> {
  return db.transaction(async (tx) => {
    await tx.lock("qie_schema_migrations");
    await tx.run(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`
    );
    const rows = await tx.query<{ version: number }>("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((r) => Number(r.version)));

    const applied: number[] = [];
    for (const migration of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
      if (done.has(migration.version)) continue;
      for (const statement of migration.statements) {
        await tx.run(renderStatement(statement, tx.dialect));
      }
      await tx.run(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)
         ON CONFLICT (version) DO NOTHING`,
        [migration.version, migration.name, new Date().toISOString()]
      );
      applied.push(migration.version);
    }
    return { applied };
  });
}
