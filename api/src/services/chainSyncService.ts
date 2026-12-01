import type { DbClient } from "../db/client.js";
import type { DealStatus, StoredDealLeg } from "../domain/types.js";
import { addTransferApproval, readTransferApprovals, removeTransferApproval } from "../domain/transferApprovals.js";
import { WebhookService } from "./webhookService.js";

export interface RelayClaimInput {
  dealIdBytes32: string;
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
  actorAddress: string;
  deadline: number;
  signature: string;
}

export interface RelayJoinSplitInput {
  dealIdBytes32: string;
  legIndex: number;
  inCommitment: string;
  inNullifier: string;
  outCommitments: [string, string];
  encryptedNotes: [string, string];
  proof: string;
}

export interface IRelayerAdapter {
  relayClaimToStealth(input: RelayClaimInput): Promise<{ txHash: string }>;
  relayJoinSplit(input: RelayJoinSplitInput): Promise<{ txHash: string }>;
}

/**
 * Vault view reads. The vault is authoritative for the threshold and for how many signers currently
 * approve a digest (a revoked signer drops out). Stored approval state is a mirror of these reads.
 */
export interface ChainStateReader {
  getLegThreshold(dealIdBytes32: string, legIndex: number): Promise<number>;
  getTransferApprovalCount(dealIdBytes32: string, legIndex: number, transferDigest: string): Promise<number>;
}

export interface ChainEvents {
  dealFunded: { dealIdBytes32: string; txHash: string; blockNumber: number }[];
  transferApproved: {
    dealIdBytes32: string;
    legIndex: number;
    transferDigest: string;
    signer: string;
    txHash?: string;
    /** Index of the log inside its block. With txHash it identifies one approval event. */
    logIndex?: number;
    blockNumber: number;
  }[];
  noteSpent: { dealIdBytes32: string; legIndex: number; nullifier: string; txHash: string; blockNumber: number }[];
  encryptedNotes: {
    dealIdBytes32: string;
    legIndex: number;
    commitment: string;
    encryptedNote: string;
    txHash: string;
    blockNumber: number;
  }[];
  dealRefunded: { dealIdBytes32: string; txHash: string; blockNumber: number }[];
}

export interface ChainEventBatch extends ChainEvents {
  /** First block this batch covers. The note index starts there, unless it already has a start. */
  fromBlock?: number;
  /** Last block covered by this batch. The cursor advances to it. */
  toBlock: number;
  /** Hash of toBlock. Poll-driven batches always carry it. */
  toBlockHash?: string;
  /** Hashes of the trailing blocks (ending at toBlock) kept for reorg detection. */
  checkpoints?: { blockNumber: number; blockHash: string }[];
}

/** Read-only view of the chain used by one sync pass. Tests inject a fake. */
export interface ChainSource {
  getBlockNumber(): Promise<number>;
  getBlockHash(blockNumber: number): Promise<string | null>;
  getEvents(fromBlock: number, toBlock: number): Promise<ChainEvents>;
  /** Vault reads run after each pass to refresh threshold and approval counts. Failures keep the stored values. */
  stateReader?: ChainStateReader;
}

export interface ChainSyncOptions {
  /** Only blocks at least this many blocks below the head are read. */
  confirmations: number;
  /** Maximum blocks read per pass. */
  maxBlockSpan: number;
  /** Reorg window: how many trailing block hashes are kept and how deep a rollback may go. */
  maxReorgDepth: number;
}

export interface ChainSyncResult {
  fromBlock: number;
  toBlock: number;
  updatedDeals: number;
}

/** Thrown when a pass starts while another pass is in progress in this process. */
export class ChainSyncBusyError extends Error {
  constructor() {
    super("chain sync poll already in progress");
    this.name = "ChainSyncBusyError";
  }
}

/** Thrown when the stored chain state diverged deeper than the reorg window. Nothing is applied. */
export class ChainReorgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainReorgError";
  }
}

/** Thrown when another writer advanced the cursor between read and apply. Nothing is applied. */
export class ChainSyncConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainSyncConflictError";
  }
}

interface DealRef {
  deal_id: string;
  originator_address: string;
}

interface LedgerRow {
  event_key: string;
  block_number: number;
  kind: string;
  deal_id_bytes32: string;
  leg_index: number;
  detail_json: string;
}

interface Cursor {
  blockNumber: number;
  blockHash: string | null;
}

type Notification = {
  owner: string;
  event: "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired";
  payload: Record<string, unknown>;
};

const SYNC_LOCK = "qie_chain_sync";
const DEFAULT_WINDOW = 64;

export class ChainSyncService {
  /** In-process guard: only one pass per service instance at a time. */
  private polling = false;

  constructor(
    private readonly db: DbClient,
    private readonly webhookService?: WebhookService
  ) {}

  async getLastSyncedBlock(): Promise<number> {
    const row = await this.db.get<{ last_block: number }>(
      "SELECT last_block FROM chain_sync_cursor WHERE id = 1"
    );
    return row ? Number(row.last_block) : 0;
  }

  /**
   * One sync pass: check the stored block hash against the chain, roll back past any reorg
   * (undoing the orphaned events), then read the confirmed range and apply it.
   * Overlapping passes in this process are rejected with ChainSyncBusyError.
   */
  async syncFromSource(source: ChainSource, options: ChainSyncOptions): Promise<ChainSyncResult> {
    if (this.polling) throw new ChainSyncBusyError();
    this.polling = true;
    try {
      return await this.runSync(source, options);
    } finally {
      this.polling = false;
    }
  }

  private async runSync(source: ChainSource, options: ChainSyncOptions): Promise<ChainSyncResult> {
    const window = Math.max(1, options.maxReorgDepth);
    const safeHead = (await source.getBlockNumber()) - options.confirmations;

    let cursor = await this.readCursor();
    if (cursor && cursor.blockHash !== null) {
      const onChain = await source.getBlockHash(cursor.blockNumber);
      if (onChain !== cursor.blockHash) {
        const anchor = await this.findCanonicalAnchor(source, window, cursor.blockNumber);
        await this.rollbackTo(anchor.blockNumber);
        cursor = anchor;
      }
    }

    const fromBlock = cursor ? cursor.blockNumber + 1 : Math.max(0, safeHead - options.maxBlockSpan);
    if (fromBlock > safeHead) {
      await this.refreshLegState(source.stateReader);
      return { fromBlock, toBlock: safeHead, updatedDeals: 0 };
    }

    const toBlock = Math.min(safeHead, fromBlock + options.maxBlockSpan - 1);
    const toHash = await source.getBlockHash(toBlock);
    if (!toHash) throw new Error("chain returned no hash for block " + toBlock);

    const checkpoints: { blockNumber: number; blockHash: string }[] = [];
    for (let b = Math.max(fromBlock, toBlock - window + 1); b < toBlock; b++) {
      const h = await source.getBlockHash(b);
      if (!h) throw new Error("chain returned no hash for block " + b);
      checkpoints.push({ blockNumber: b, blockHash: h });
    }
    checkpoints.push({ blockNumber: toBlock, blockHash: toHash });

    const events = await source.getEvents(fromBlock, toBlock);
    const batch: ChainEventBatch = { ...events, fromBlock, toBlock, toBlockHash: toHash, checkpoints };
    const { updatedDeals } = await this.applyBatch(batch, cursor ? cursor.blockNumber : null, window);
    await this.refreshLegState(source.stateReader);
    return { fromBlock, toBlock, updatedDeals };
  }

  /** Walks stored checkpoints below the mismatched one, newest first, to a block still on chain. */
  private async findCanonicalAnchor(source: ChainSource, window: number, mismatchedBlock: number): Promise<Cursor> {
    const rows = await this.db.query<{ block_number: number; block_hash: string | null }>(
      "SELECT block_number, block_hash FROM chain_sync_checkpoints ORDER BY block_number DESC LIMIT ?",
      [window + 1]
    );
    for (const row of rows) {
      const n = Number(row.block_number);
      if (n === mismatchedBlock || row.block_hash === null) continue;
      if ((await source.getBlockHash(n)) === row.block_hash) {
        return { blockNumber: n, blockHash: row.block_hash };
      }
    }
    throw new ChainReorgError(
      "chain diverged more than " + window + " blocks below block " + mismatchedBlock + "; no events applied"
    );
  }

  /** Undoes every applied event above blockNumber, then moves the cursor back to blockNumber. */
  private async rollbackTo(blockNumber: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.lock(SYNC_LOCK);
      const orphaned = await tx.query<LedgerRow>(
        `SELECT event_key, block_number, kind, deal_id_bytes32, leg_index, detail_json
         FROM chain_event_ledger WHERE block_number > ? ORDER BY block_number DESC, event_key DESC`,
        [blockNumber]
      );
      // Orphaned rows are removed before any undo, so an undo sees only the events that survive the rollback.
      await tx.run("DELETE FROM chain_event_ledger WHERE block_number > ?", [blockNumber]);
      await tx.run("DELETE FROM chain_sync_checkpoints WHERE block_number > ?", [blockNumber]);
      const affected = new Set<string>();
      for (const ev of orphaned) {
        await this.undoEvent(tx, ev);
        affected.add(ev.deal_id_bytes32.toLowerCase());
      }
      for (const dealKey of affected) {
        await this.recomputeStatus(tx, dealKey);
      }
      await this.setCursor(tx, blockNumber);
    });
  }

  private async undoEvent(tx: DbClient, ev: LedgerRow): Promise<void> {
    const dealKey = ev.deal_id_bytes32.toLowerCase();
    const detail = JSON.parse(ev.detail_json) as Record<string, string>;
    if (ev.kind === "transferApproved") {
      const digest = String(detail.transferDigest).toLowerCase();
      const signer = String(detail.signer).toLowerCase();
      // Another surviving log may still record the same signer's approval of the same digest. Keep it then.
      const survivors = await tx.query<{ detail_json: string }>(
        "SELECT detail_json FROM chain_event_ledger WHERE kind = 'transferApproved' AND LOWER(deal_id_bytes32) = ? AND leg_index = ?",
        [dealKey, ev.leg_index]
      );
      const stillRecorded = survivors.some((row) => {
        const other = JSON.parse(row.detail_json) as Record<string, string>;
        return String(other.transferDigest).toLowerCase() === digest && String(other.signer).toLowerCase() === signer;
      });
      if (stillRecorded) return;
      await this.updateLeg(tx, dealKey, ev.leg_index, (leg) => {
        const approvals = readTransferApprovals(leg);
        removeTransferApproval(approvals, digest, signer);
        leg.transferApprovals = approvals;
      });
    } else if (ev.kind === "noteSpent") {
      await this.updateLeg(tx, dealKey, ev.leg_index, (leg) => {
        if (leg.settledTxHash === detail.txHash) delete leg.settledTxHash;
      });
    } else if (ev.kind === "encryptedNote") {
      await tx.run(
        "DELETE FROM encrypted_notes WHERE LOWER(deal_id_bytes32) = ? AND leg_index = ? AND commitment = ? AND tx_hash = ?",
        [dealKey, ev.leg_index, detail.commitment, detail.txHash]
      );
    }
    // dealFunded and dealRefunded carry no leg state; recomputeStatus derives the deal status.
  }

  private async updateLeg(
    tx: DbClient,
    dealKey: string,
    legIndex: number,
    mutate: (leg: StoredDealLeg) => void
  ): Promise<void> {
    const deal = await tx.get<DealRef>("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = ?", [dealKey]);
    if (!deal) return;
    const row = await tx.get<{ payload_json: string }>(
      "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = ?",
      [deal.deal_id, legIndex]
    );
    if (!row) return;
    const leg = JSON.parse(row.payload_json) as StoredDealLeg;
    mutate(leg);
    await tx.run("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?", [
      JSON.stringify(leg),
      deal.deal_id,
      legIndex,
    ]);
  }

  /**
   * The chain is authoritative about funds. A DRAFT deal becomes FUNDED. A deal cancelled in the database but
   * funded on chain also becomes FUNDED, with an audit row. A deal the chain refunded stays CANCELLED.
   * Returns true when the deal status changed to FUNDED.
   */
  private async applyDealFunded(tx: DbClient, deal: DealRef, dealIdBytes32: string, txHash: string): Promise<boolean> {
    const fromDraft = await tx.run("UPDATE deals SET status = 'FUNDED' WHERE deal_id = ? AND status = 'DRAFT'", [deal.deal_id]);
    if (fromDraft.changes > 0) return true;
    const refunded = await tx.get<{ event_key: string }>(
      "SELECT event_key FROM chain_event_ledger WHERE LOWER(deal_id_bytes32) = ? AND kind = 'dealRefunded' LIMIT 1",
      [dealIdBytes32.toLowerCase()]
    );
    if (refunded) return false;
    const reopened = await tx.run("UPDATE deals SET status = 'FUNDED' WHERE deal_id = ? AND status = 'CANCELLED'", [deal.deal_id]);
    if (reopened.changes === 0) return false;
    await tx.run("INSERT INTO audit_events (deal_id, actor_address, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?)", [
      deal.deal_id,
      deal.originator_address,
      "DEAL_FUNDED_AFTER_CANCEL",
      JSON.stringify({ txHash }),
      new Date().toISOString(),
    ]);
    return true;
  }

  /** Derives a deal's status from the surviving ledger and leg state (used after rollback). */
  private async recomputeStatus(tx: DbClient, dealKey: string): Promise<void> {
    const deal = await tx.get<DealRef>("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = ?", [dealKey]);
    if (!deal) return;
    const refunded = await tx.get<{ event_key: string }>(
      "SELECT event_key FROM chain_event_ledger WHERE LOWER(deal_id_bytes32) = ? AND kind = 'dealRefunded' LIMIT 1",
      [dealKey]
    );
    const funded = await tx.get<{ event_key: string }>(
      "SELECT event_key FROM chain_event_ledger WHERE LOWER(deal_id_bytes32) = ? AND kind = 'dealFunded' LIMIT 1",
      [dealKey]
    );
    const legRows = await tx.query<{ payload_json: string }>("SELECT payload_json FROM deal_legs WHERE deal_id = ?", [deal.deal_id]);
    const legs = legRows.map((r) => JSON.parse(r.payload_json) as StoredDealLeg);
    const settled = legs.filter((l) => Boolean(l.settledTxHash)).length;

    let status: DealStatus = "DRAFT";
    if (refunded) status = "CANCELLED";
    else if (settled > 0) status = settled === legs.length ? "SETTLED" : "PARTIALLY_SETTLED";
    else if (funded) status = "FUNDED";
    await tx.run("UPDATE deals SET status = ? WHERE deal_id = ?", [status, deal.deal_id]);
  }

  private async readCursor(): Promise<Cursor | null> {
    const row = await this.db.get<{ block_number: number; block_hash: string | null }>(
      "SELECT block_number, block_hash FROM chain_sync_checkpoints ORDER BY block_number DESC LIMIT 1"
    );
    if (row) return { blockNumber: Number(row.block_number), blockHash: row.block_hash };
    const legacy = await this.getLastSyncedBlock();
    return legacy > 0 ? { blockNumber: legacy, blockHash: null } : null;
  }

  private async setCursor(tx: DbClient, blockNumber: number): Promise<void> {
    await tx.run(
      `INSERT INTO chain_sync_cursor (id, last_block) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET last_block = excluded.last_block`,
      [blockNumber]
    );
  }

  /** Inserts a ledger row; returns false when the event was already applied (dedup). */
  private async recordLedger(
    tx: DbClient,
    eventKey: string,
    blockNumber: number,
    kind: string,
    dealIdBytes32: string,
    legIndex: number,
    detail: Record<string, unknown>
  ): Promise<boolean> {
    const res = await tx.run(
      `INSERT INTO chain_event_ledger (event_key, block_number, kind, deal_id_bytes32, leg_index, detail_json)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (event_key) DO NOTHING`,
      [eventKey, blockNumber, kind, dealIdBytes32, legIndex, JSON.stringify(detail)]
    );
    return res.changes > 0;
  }

  async applyEventBatch(batch: ChainEventBatch): Promise<{ updatedDeals: number }> {
    return this.applyBatch(batch, undefined, DEFAULT_WINDOW);
  }

  private async applyBatch(
    batch: ChainEventBatch,
    expectedCursor: number | null | undefined,
    window: number
  ): Promise<{ updatedDeals: number }> {
    const notifications: Notification[] = [];

    const updatedDeals = await this.db.transaction(async (tx) => {
      await tx.lock(SYNC_LOCK);
      if (expectedCursor !== undefined) {
        const current = await this.readCursor();
        const currentBlock = current ? current.blockNumber : null;
        if (currentBlock !== expectedCursor) {
          throw new ChainSyncConflictError("cursor moved from " + expectedCursor + " to " + currentBlock + " during sync");
        }
      }

      let updated = 0;
      // A log's own block is what rollback and the ledger key on. Substituting batch.toBlock would file an event
      // above its real height, so a rollback to a block between the two would wrongly keep it.
      const blockOf = (n: number) => {
        if (!Number.isSafeInteger(n) || n < 0) throw new Error("chain event is missing its block number");
        return n;
      };
      const findDeal = (dealIdBytes32: string) =>
        tx.get<DealRef>("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = LOWER(?)", [
          dealIdBytes32,
        ]);

      for (const ev of batch.dealFunded) {
        const key = ev.dealIdBytes32.toLowerCase();
        const fresh = await this.recordLedger(tx, "F|" + ev.txHash + "|" + key, blockOf(ev.blockNumber), "dealFunded", ev.dealIdBytes32, 0, { txHash: ev.txHash });
        if (!fresh) continue;
        const deal = await findDeal(ev.dealIdBytes32);
        if (deal) {
          if (await this.applyDealFunded(tx, deal, ev.dealIdBytes32, ev.txHash)) {
            updated++;
            notifications.push({ owner: deal.originator_address, event: "deal.funded", payload: { dealId: deal.deal_id, txHash: ev.txHash } });
          }
        }
      }

      for (const ev of batch.transferApproved) {
        const key = ev.dealIdBytes32.toLowerCase();
        // One ledger row per log. Batches without a logIndex fall back to digest and signer.
        const logPart =
          ev.logIndex !== undefined
            ? "L" + ev.logIndex
            : ev.transferDigest.toLowerCase() + "|" + ev.signer.toLowerCase();
        const fresh = await this.recordLedger(
          tx,
          "A|" + (ev.txHash ?? "") + "|" + key + "|" + ev.legIndex + "|" + logPart,
          blockOf(ev.blockNumber),
          "transferApproved",
          ev.dealIdBytes32,
          ev.legIndex,
          { signer: ev.signer, transferDigest: ev.transferDigest }
        );
        if (!fresh) continue;
        const deal = await findDeal(ev.dealIdBytes32);
        if (!deal) continue;
        const legRow = await tx.get<{ payload_json: string }>(
          "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = ?",
          [deal.deal_id, ev.legIndex]
        );
        if (legRow) {
          const leg = JSON.parse(legRow.payload_json) as StoredDealLeg;
          const approvals = readTransferApprovals(leg);
          if (addTransferApproval(approvals, ev.transferDigest, ev.signer)) {
            leg.transferApprovals = approvals;
            await tx.run("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?", [
              JSON.stringify(leg),
              deal.deal_id,
              ev.legIndex,
            ]);
            notifications.push({
              owner: deal.originator_address,
              event: "leg.approved",
              payload: { dealId: deal.deal_id, legIndex: ev.legIndex, transferDigest: ev.transferDigest, signer: ev.signer },
            });
          }
        }
      }

      for (const ev of batch.noteSpent) {
        const key = ev.dealIdBytes32.toLowerCase();
        const fresh = await this.recordLedger(
          tx,
          "N|" + ev.txHash + "|" + key + "|" + ev.legIndex + "|" + ev.nullifier.toLowerCase(),
          blockOf(ev.blockNumber),
          "noteSpent",
          ev.dealIdBytes32,
          ev.legIndex,
          { txHash: ev.txHash, nullifier: ev.nullifier }
        );
        if (!fresh) continue;
        const deal = await findDeal(ev.dealIdBytes32);
        if (!deal) continue;

        const legRow = await tx.get<{ payload_json: string }>(
          "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = ?",
          [deal.deal_id, ev.legIndex]
        );
        if (legRow) {
          const leg = JSON.parse(legRow.payload_json) as StoredDealLeg;
          leg.settledTxHash = ev.txHash;
          await tx.run("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?", [
            JSON.stringify(leg),
            deal.deal_id,
            ev.legIndex,
          ]);
        }

        const allLegs = await tx.query<{ payload_json: string }>("SELECT payload_json FROM deal_legs WHERE deal_id = ?", [deal.deal_id]);
        const parsed = allLegs.map((r) => JSON.parse(r.payload_json) as StoredDealLeg);
        const settledCount = parsed.filter((l) => Boolean(l.settledTxHash)).length;
        const newStatus: DealStatus = settledCount === parsed.length ? "SETTLED" : "PARTIALLY_SETTLED";
        await tx.run("UPDATE deals SET status = ? WHERE deal_id = ?", [newStatus, deal.deal_id]);
        updated++;
        notifications.push({
          owner: deal.originator_address,
          event: "leg.settled",
          payload: { dealId: deal.deal_id, legIndex: ev.legIndex, txHash: ev.txHash, status: newStatus },
        });
      }

      for (const ev of batch.encryptedNotes) {
        const fresh = await this.recordLedger(
          tx,
          "E|" + ev.txHash + "|" + ev.dealIdBytes32.toLowerCase() + "|" + ev.legIndex + "|" + ev.commitment.toLowerCase(),
          blockOf(ev.blockNumber),
          "encryptedNote",
          ev.dealIdBytes32,
          ev.legIndex,
          { commitment: ev.commitment, encryptedNote: ev.encryptedNote, txHash: ev.txHash }
        );
        if (!fresh) continue;
        await tx.run(
          `INSERT INTO encrypted_notes (deal_id_bytes32, leg_index, commitment, encrypted_note, tx_hash, created_at, block_number)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [ev.dealIdBytes32, ev.legIndex, ev.commitment, ev.encryptedNote, ev.txHash, new Date().toISOString(), blockOf(ev.blockNumber)]
        );
      }

      for (const ev of batch.dealRefunded) {
        const key = ev.dealIdBytes32.toLowerCase();
        const fresh = await this.recordLedger(tx, "R|" + ev.txHash + "|" + key, blockOf(ev.blockNumber), "dealRefunded", ev.dealIdBytes32, 0, { txHash: ev.txHash });
        if (!fresh) continue;
        const deal = await findDeal(ev.dealIdBytes32);
        if (deal) {
          await tx.run("UPDATE deals SET status = 'CANCELLED' WHERE deal_id = ?", [deal.deal_id]);
          updated++;
          notifications.push({ owner: deal.originator_address, event: "deal.expired", payload: { dealId: deal.deal_id, txHash: ev.txHash } });
        }
      }

      const checkpoints = batch.checkpoints ?? [{ blockNumber: batch.toBlock, blockHash: batch.toBlockHash ?? null }];
      for (const cp of checkpoints) {
        await tx.run(
          `INSERT INTO chain_sync_checkpoints (block_number, block_hash) VALUES (?, ?)
           ON CONFLICT (block_number) DO UPDATE SET block_hash = excluded.block_hash`,
          [cp.blockNumber, cp.blockHash]
        );
      }
      await tx.run("DELETE FROM chain_sync_checkpoints WHERE block_number < ?", [batch.toBlock - window + 1]);
      if (batch.fromBlock !== undefined) {
        // The first batch sets where the note index starts. Later batches keep that start.
        await tx.run(
          `INSERT INTO note_index_state (id, indexed_from_block) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET indexed_from_block = COALESCE(note_index_state.indexed_from_block, excluded.indexed_from_block)`,
          [batch.fromBlock]
        );
      }
      await this.setCursor(tx, batch.toBlock);

      return updated;
    });

    if (this.webhookService) {
      const webhooks = this.webhookService;
      // The chain state is already committed. Deliveries run in parallel, so a slow target costs one timeout
      // rather than one per target. One failed delivery does not stop the rest.
      const results = await Promise.allSettled(
        notifications.map(async (n) => webhooks.dispatchEvent(n.owner, n.event, n.payload))
      );
      results.forEach((result, i) => {
        if (result.status === "rejected") console.warn("webhook dispatch failed for event " + notifications[i].event);
      });
    }

    return { updatedDeals };
  }

  /**
   * Mirrors the vault's threshold and per-digest approval counts into the stored legs of live deals.
   * The vault is authoritative: the stored approvalThreshold and approvedByCount follow its reads.
   * declaredThreshold keeps the creator's value. A failed read keeps the stored values for that leg.
   */
  private async refreshLegState(reader: ChainStateReader | undefined): Promise<void> {
    if (!reader) return;
    const rows = await this.db.query<{ deal_id: string; deal_id_bytes32: string; payload_json: string }>(
      `SELECT d.deal_id, d.deal_id_bytes32, l.payload_json
       FROM deal_legs l JOIN deals d ON d.deal_id = l.deal_id
       WHERE d.status IN ('FUNDED', 'PARTIALLY_SETTLED')`
    );
    let skipped = 0;
    for (const row of rows) {
      const leg = JSON.parse(row.payload_json) as StoredDealLeg;
      try {
        const threshold = await reader.getLegThreshold(row.deal_id_bytes32, leg.legIndex);
        const approvals = readTransferApprovals(leg);
        const counts: number[] = [];
        for (const t of approvals) {
          counts.push(await reader.getTransferApprovalCount(row.deal_id_bytes32, leg.legIndex, t.transferDigest));
        }
        const isUint8 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 255;
        if (!isUint8(threshold) || counts.some((c) => !isUint8(c))) {
          throw new Error("vault returned an out-of-range value");
        }
        if (leg.declaredThreshold === undefined) leg.declaredThreshold = leg.approvalThreshold;
        // Zero means the vault has no threshold for the leg yet. The stored value stays in that case.
        if (threshold >= 1) leg.approvalThreshold = threshold;
        approvals.forEach((t, i) => {
          t.approvedByCount = counts[i];
        });
        leg.transferApprovals = approvals;
        const next = JSON.stringify(leg);
        if (next !== row.payload_json) {
          await this.db.run("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?", [
            next,
            row.deal_id,
            leg.legIndex,
          ]);
        }
      } catch {
        skipped++;
      }
    }
    if (skipped > 0) {
      console.warn("vault state refresh kept stored values for " + skipped + " leg(s)");
    }
  }
}
