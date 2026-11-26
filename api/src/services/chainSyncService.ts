import type { SqliteDb } from "../db/sqlite.js";
import type { DealStatus, StoredDealLeg } from "../domain/types.js";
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

export interface ChainEventBatch {
  toBlock: number;
  dealFunded: { dealIdBytes32: string; txHash: string }[];
  legApproved: { dealIdBytes32: string; legIndex: number; signer: string }[];
  noteSpent: { dealIdBytes32: string; legIndex: number; nullifier: string; txHash: string }[];
  encryptedNotes: {
    dealIdBytes32: string;
    legIndex: number;
    commitment: string;
    encryptedNote: string;
    txHash: string;
  }[];
  dealRefunded: { dealIdBytes32: string; txHash: string }[];
}

export class ChainSyncService {
  constructor(
    private readonly db: SqliteDb,
    private readonly webhookService?: WebhookService
  ) {}

  getLastSyncedBlock(): number {
    const row = this.db.prepare("SELECT last_block FROM chain_sync_cursor WHERE id = 1").get() as
      | { last_block: number }
      | undefined;
    return row ? row.last_block : 0;
  }

  async applyEventBatch(batch: ChainEventBatch): Promise<{ updatedDeals: number }> {
    let updatedDeals = 0;
    const notifications: { owner: string; event: "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired"; payload: Record<string, unknown> }[] = [];

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const ev of batch.dealFunded) {
        const deal = this.db
          .prepare("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = LOWER(?)")
          .get(ev.dealIdBytes32) as { deal_id: string; originator_address: string } | undefined;
        if (deal) {
          this.db.prepare("UPDATE deals SET status = 'FUNDED' WHERE deal_id = ? AND status = 'DRAFT'").run(deal.deal_id);
          updatedDeals++;
          notifications.push({ owner: deal.originator_address, event: "deal.funded", payload: { dealId: deal.deal_id, txHash: ev.txHash } });
        }
      }

      for (const ev of batch.legApproved) {
        const deal = this.db
          .prepare("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = LOWER(?)")
          .get(ev.dealIdBytes32) as { deal_id: string; originator_address: string } | undefined;
        if (!deal) continue;
        const legRow = this.db
          .prepare("SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = ?")
          .get(deal.deal_id, ev.legIndex) as { payload_json: string } | undefined;
        if (legRow) {
          const leg = JSON.parse(legRow.payload_json) as StoredDealLeg;
          if (!leg.approvedBy.some((a) => a.toLowerCase() === ev.signer.toLowerCase())) {
            leg.approvedBy.push(ev.signer);
            this.db
              .prepare("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?")
              .run(JSON.stringify(leg), deal.deal_id, ev.legIndex);
            notifications.push({ owner: deal.originator_address, event: "leg.approved", payload: { dealId: deal.deal_id, legIndex: ev.legIndex, signer: ev.signer } });
          }
        }
      }

      for (const ev of batch.noteSpent) {
        const deal = this.db
          .prepare("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = LOWER(?)")
          .get(ev.dealIdBytes32) as { deal_id: string; originator_address: string } | undefined;
        if (!deal) continue;

        const legRow = this.db
          .prepare("SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = ?")
          .get(deal.deal_id, ev.legIndex) as { payload_json: string } | undefined;
        if (legRow) {
          const leg = JSON.parse(legRow.payload_json) as StoredDealLeg;
          leg.settledTxHash = ev.txHash;
          this.db
            .prepare("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = ?")
            .run(JSON.stringify(leg), deal.deal_id, ev.legIndex);
        }

        const allLegs = this.db
          .prepare("SELECT payload_json FROM deal_legs WHERE deal_id = ?")
          .all(deal.deal_id) as { payload_json: string }[];
        const parsed = allLegs.map((r) => JSON.parse(r.payload_json) as StoredDealLeg);
        const settledCount = parsed.filter((l) => Boolean(l.settledTxHash)).length;
        const newStatus: DealStatus = settledCount === parsed.length ? "SETTLED" : "PARTIALLY_SETTLED";
        this.db.prepare("UPDATE deals SET status = ? WHERE deal_id = ?").run(newStatus, deal.deal_id);
        updatedDeals++;
        notifications.push({
          owner: deal.originator_address,
          event: "leg.settled",
          payload: { dealId: deal.deal_id, legIndex: ev.legIndex, txHash: ev.txHash, status: newStatus },
        });
      }

      for (const ev of batch.encryptedNotes) {
        this.db
          .prepare(
            `INSERT INTO encrypted_notes (deal_id_bytes32, leg_index, commitment, encrypted_note, tx_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(ev.dealIdBytes32, ev.legIndex, ev.commitment, ev.encryptedNote, ev.txHash, new Date().toISOString());
      }

      for (const ev of batch.dealRefunded) {
        const deal = this.db
          .prepare("SELECT deal_id, originator_address FROM deals WHERE LOWER(deal_id_bytes32) = LOWER(?)")
          .get(ev.dealIdBytes32) as { deal_id: string; originator_address: string } | undefined;
        if (deal) {
          this.db.prepare("UPDATE deals SET status = 'CANCELLED' WHERE deal_id = ?").run(deal.deal_id);
          updatedDeals++;
          notifications.push({ owner: deal.originator_address, event: "deal.expired", payload: { dealId: deal.deal_id, txHash: ev.txHash } });
        }
      }

      this.db
        .prepare(
          `INSERT INTO chain_sync_cursor (id, last_block) VALUES (1, ?)
           ON CONFLICT(id) DO UPDATE SET last_block = excluded.last_block`
        )
        .run(batch.toBlock);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    if (this.webhookService) {
      for (const n of notifications) {
        await this.webhookService.dispatchEvent(n.owner, n.event, n.payload);
      }
    }

    return { updatedDeals };
  }
}
