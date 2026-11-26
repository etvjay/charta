import type { SqliteDb } from "./sqlite.js";
import type { DealRecord, DealStatus, StoredDealLeg } from "../domain/types.js";

/**
 * Storage abstraction allowing the Business API to run on embedded SQLite (default/local)
 * or PostgreSQL (multi-replica production) without changing domain services.
 */
export interface IDealStore {
  getDeal(dealId: string): Promise<DealRecord | null>;
  listDealsForActor(
    actorAddress: string,
    statusFilter?: DealStatus,
    limit?: number,
    offset?: number
  ): Promise<{ total: number; deals: DealRecord[] }>;
  getLegsForDeal(dealId: string): Promise<StoredDealLeg[]>;
  updateDealStatus(dealId: string, status: DealStatus): Promise<void>;
  close(): Promise<void>;
}

interface PgPoolLike {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
}

/**
 * PostgreSQL-backed store implementing IDealStore.
 * Uses parameterized queries ($1, $2, ...) compatible with `pg.Pool`.
 */
export class PostgresDealStore implements IDealStore {
  constructor(private readonly pool: PgPoolLike) {}

  async initSchema(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS deals (
        deal_id TEXT PRIMARY KEY,
        deal_id_bytes32 TEXT NOT NULL UNIQUE,
        originator_address TEXT NOT NULL,
        originator_qie_id TEXT NOT NULL,
        deal_root TEXT NOT NULL,
        total_amount_base_units TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS deal_legs (
        deal_id TEXT NOT NULL REFERENCES deals(deal_id) ON DELETE CASCADE,
        leg_index INTEGER NOT NULL,
        title TEXT NOT NULL,
        actor_address TEXT NOT NULL,
        actor_qie_id TEXT,
        actor_spending_pub_key TEXT NOT NULL,
        observer_addresses_json JSONB NOT NULL,
        amount_base_units TEXT NOT NULL,
        approval_threshold INTEGER NOT NULL,
        approver_addresses_json JSONB NOT NULL,
        terms_json JSONB NOT NULL,
        encrypted_terms_blob TEXT,
        redacted_for_actor_json JSONB NOT NULL,
        redacted_for_observer_json JSONB NOT NULL,
        stealth_envelope_json JSONB NOT NULL,
        merkle_leaf TEXT NOT NULL,
        merkle_proof_json JSONB NOT NULL,
        approved_by_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        settled_tx_hash TEXT,
        PRIMARY KEY (deal_id, leg_index)
      );
    `);
  }

  async getDeal(dealId: string): Promise<DealRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT deal_id, deal_id_bytes32, originator_address, originator_qie_id, deal_root,
              total_amount_base_units, expires_at, status, created_at
       FROM deals WHERE deal_id = $1`,
      [dealId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      dealId: String(row.deal_id),
      dealIdBytes32: String(row.deal_id_bytes32),
      originatorAddress: String(row.originator_address),
      originatorQieId: String(row.originator_qie_id),
      dealRoot: String(row.deal_root),
      totalAmountBaseUnits: String(row.total_amount_base_units),
      expiresAt: Number(row.expires_at),
      status: String(row.status) as DealStatus,
      createdAt: String(row.created_at),
    };
  }

  async listDealsForActor(
    actorAddress: string,
    statusFilter?: DealStatus,
    limit = 20,
    offset = 0
  ): Promise<{ total: number; deals: DealRecord[] }> {
    const addr = actorAddress.toLowerCase();
    const params: unknown[] = [addr, `%"${addr}"%`];
    const statusClause = statusFilter ? ` AND d.status = $3` : "";
    if (statusFilter) params.push(statusFilter);

    const countRes = await this.pool.query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT d.deal_id)::text AS cnt
       FROM deals d
       LEFT JOIN deal_legs l ON l.deal_id = d.deal_id
       WHERE (LOWER(d.originator_address) = $1
          OR LOWER(l.actor_address) = $1
          OR LOWER(l.approver_addresses_json::text) LIKE $2
          OR LOWER(l.observer_addresses_json::text) LIKE $2)${statusClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);

    const listParams = [...params, limit, offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rowsRes = await this.pool.query<Record<string, unknown>>(
      `SELECT DISTINCT d.deal_id, d.deal_id_bytes32, d.originator_address, d.originator_qie_id,
              d.deal_root, d.total_amount_base_units, d.expires_at, d.status, d.created_at
       FROM deals d
       LEFT JOIN deal_legs l ON l.deal_id = d.deal_id
       WHERE (LOWER(d.originator_address) = $1
          OR LOWER(l.actor_address) = $1
          OR LOWER(l.approver_addresses_json::text) LIKE $2
          OR LOWER(l.observer_addresses_json::text) LIKE $2)${statusClause}
       ORDER BY d.created_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      listParams
    );

    return {
      total,
      deals: rowsRes.rows.map((row) => ({
        dealId: String(row.deal_id),
        dealIdBytes32: String(row.deal_id_bytes32),
        originatorAddress: String(row.originator_address),
        originatorQieId: String(row.originator_qie_id),
        dealRoot: String(row.deal_root),
        totalAmountBaseUnits: String(row.total_amount_base_units),
        expiresAt: Number(row.expires_at),
        status: String(row.status) as DealStatus,
        createdAt: String(row.created_at),
      })),
    };
  }

  async getLegsForDeal(dealId: string): Promise<StoredDealLeg[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM deal_legs WHERE deal_id = $1 ORDER BY leg_index ASC`,
      [dealId]
    );
    return res.rows.map((r) => ({
      dealId: String(r.deal_id),
      legIndex: Number(r.leg_index),
      title: String(r.title),
      actorAddress: String(r.actor_address),
      actorQieId: r.actor_qie_id ? String(r.actor_qie_id) : undefined,
      actorSpendingPubKey: String(r.actor_spending_pub_key),
      observerAddresses: r.observer_addresses_json as string[],
      amountBaseUnits: String(r.amount_base_units),
      approvalThreshold: Number(r.approval_threshold),
      approverAddresses: r.approver_addresses_json as string[],
      terms: r.terms_json as Record<string, string>,
      encryptedTermsBlob: r.encrypted_terms_blob ? String(r.encrypted_terms_blob) : undefined,
      redactedFieldsForActor: r.redacted_for_actor_json as string[],
      redactedFieldsForObserver: r.redacted_for_observer_json as string[],
      stealthEnvelope: r.stealth_envelope_json as StoredDealLeg["stealthEnvelope"],
      merkleLeaf: String(r.merkle_leaf),
      merkleProof: r.merkle_proof_json as string[],
      approvedBy: r.approved_by_json as string[],
      settledTxHash: r.settled_tx_hash ? String(r.settled_tx_hash) : undefined,
    }));
  }

  async updateDealStatus(dealId: string, status: DealStatus): Promise<void> {
    await this.pool.query(`UPDATE deals SET status = $1 WHERE deal_id = $2`, [status, dealId]);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export class SqliteDealStore implements IDealStore {
  constructor(private readonly db: SqliteDb) {}

  async getDeal(dealId: string): Promise<DealRecord | null> {
    const row = this.db
      .prepare(
        `SELECT deal_id, deal_id_bytes32, originator_address, originator_qie_id, deal_root,
                total_amount_base_units, expires_at, status, created_at
         FROM deals WHERE deal_id = ?`
      )
      .get(dealId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      dealId: String(row.deal_id),
      dealIdBytes32: String(row.deal_id_bytes32),
      originatorAddress: String(row.originator_address),
      originatorQieId: String(row.originator_qie_id),
      dealRoot: String(row.deal_root),
      totalAmountBaseUnits: String(row.total_amount_base_units),
      expiresAt: Number(row.expires_at),
      status: String(row.status) as DealStatus,
      createdAt: String(row.created_at),
    };
  }

  async listDealsForActor(
    actorAddress: string,
    statusFilter?: DealStatus,
    limit = 20,
    offset = 0
  ): Promise<{ total: number; deals: DealRecord[] }> {
    const addr = actorAddress.toLowerCase();
    const pattern = `%"${addr}"%`;
    const statusClause = statusFilter ? ` AND d.status = ?` : "";
    const params: (string | number)[] = [addr, addr, pattern, pattern];
    if (statusFilter) params.push(statusFilter);

    const countRow = this.db
      .prepare(
        `SELECT COUNT(DISTINCT d.deal_id) AS cnt FROM deals d
         LEFT JOIN deal_legs l ON l.deal_id = d.deal_id
         WHERE (LOWER(d.originator_address) = ? OR LOWER(l.actor_address) = ?
            OR LOWER(l.approver_addresses_json) LIKE ? OR LOWER(l.observer_addresses_json) LIKE ?)${statusClause}`
      )
      .get(...params) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT DISTINCT d.deal_id, d.deal_id_bytes32, d.originator_address, d.originator_qie_id,
                d.deal_root, d.total_amount_base_units, d.expires_at, d.status, d.created_at
         FROM deals d LEFT JOIN deal_legs l ON l.deal_id = d.deal_id
         WHERE (LOWER(d.originator_address) = ? OR LOWER(l.actor_address) = ?
            OR LOWER(l.approver_addresses_json) LIKE ? OR LOWER(l.observer_addresses_json) LIKE ?)${statusClause}
         ORDER BY d.created_at DESC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as Record<string, unknown>[];

    return {
      total: Number(countRow?.cnt ?? 0),
      deals: rows.map((row) => ({
        dealId: String(row.deal_id),
        dealIdBytes32: String(row.deal_id_bytes32),
        originatorAddress: String(row.originator_address),
        originatorQieId: String(row.originator_qie_id),
        dealRoot: String(row.deal_root),
        totalAmountBaseUnits: String(row.total_amount_base_units),
        expiresAt: Number(row.expires_at),
        status: String(row.status) as DealStatus,
        createdAt: String(row.created_at),
      })),
    };
  }

  async getLegsForDeal(): Promise<StoredDealLeg[]> {
    return [];
  }

  async updateDealStatus(dealId: string, status: DealStatus): Promise<void> {
    this.db.prepare("UPDATE deals SET status = ? WHERE deal_id = ?").run(status, dealId);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
