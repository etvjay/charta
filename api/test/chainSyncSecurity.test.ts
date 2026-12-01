import { describe, it, expect } from "vitest";
import { Interface, Wallet, keccak256, toUtf8Bytes } from "ethers";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import {
  ChainSyncService,
  ChainSyncBusyError,
  ChainReorgError,
  type ChainEventBatch,
  type ChainEvents,
} from "../src/services/chainSyncService.js";
import { ComplianceService } from "../src/services/complianceService.js";
import type { TransferApproval } from "../src/domain/types.js";
import { DealService } from "../src/services/dealService.js";
import { pollVaultEvents, VAULT_ABI } from "../src/adapters/evmRelayerAdapter.js";
import { randomDealSalt } from "../src/crypto/dealId.js";
import { testDbConfig } from "./helpers/db.js";

const VAULT = "0x" + "ee".repeat(20);
const ORIGINATOR = "0x1111111111111111111111111111111111111111";
const ROOT = "0x" + "77".repeat(32);
const iface = new Interface(VAULT_ABI);
const hashAt = (tag: string, n: number) => keccak256(toUtf8Bytes(tag + ":" + n));

interface FakeLog {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
  blockNumber: number;
  blockHash: string;
}

/** In-memory chain: canonical hash per height, plus vault logs. No RPC. */
class FakeChain {
  head: number;
  logs: FakeLog[] = [];
  getLogsCalls: Array<{ fromBlock: number; toBlock: number }> = [];
  gate: Promise<void> | null = null;
  private tag: string;
  private hashes = new Map<number, string>();

  constructor(tag: string, head: number) {
    this.tag = tag;
    this.head = head;
    for (let n = 0; n <= head; n++) this.hashes.set(n, hashAt(tag, n));
  }

  get provider() {
    return {
      getBlockNumber: async (): Promise<number> => {
        if (this.gate) await this.gate;
        return this.head;
      },
      getBlock: async (n: number) => (n <= this.head ? { number: n, hash: this.hashes.get(n)! } : null),
      getLogs: async (f: { fromBlock: number; toBlock: number }) => {
        this.getLogsCalls.push({ fromBlock: f.fromBlock, toBlock: f.toBlock });
        return this.logs.filter((l) => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock);
      },
    };
  }

  advance(head: number) {
    for (let n = this.head + 1; n <= head; n++) this.hashes.set(n, hashAt(this.tag, n));
    this.head = head;
  }

  /** Replaces the canonical chain from height `from` upward with a new fork tagged `tag`. */
  reorg(tag: string, from: number, newLogs: FakeLog[]) {
    this.tag = tag;
    for (let n = from; n <= this.head; n++) this.hashes.set(n, hashAt(tag, n));
    this.logs = this.logs.filter((l) => l.blockNumber < from).concat(newLogs);
  }
}

function fundedLog(block: number, dealIdBytes32: string, tx: string): FakeLog {
  const { topics, data } = iface.encodeEventLog(iface.getEvent("DealFunded")!, [
    dealIdBytes32,
    ORIGINATOR,
    ROOT,
    1000000n,
    1,
    9999999999,
  ]);
  return { address: VAULT, topics, data, transactionHash: tx, blockNumber: block, blockHash: "0x" + "00".repeat(32) };
}

const DIGEST_A = "0x" + "a1".repeat(32);
const DIGEST_B = "0x" + "b2".repeat(32);

/** Lowercases digests and approvers so assertions do not depend on address checksumming. */
function byDigest(list: TransferApproval[]) {
  return list.map((t) => ({
    transferDigest: t.transferDigest.toLowerCase(),
    approvedBy: t.approvedBy.map((a) => a.toLowerCase()),
  }));
}

function approvedLog(
  block: number,
  dealIdBytes32: string,
  legIndex: number,
  signer: string,
  tx: string,
  transferDigest: string = DIGEST_A
): FakeLog {
  const { topics, data } = iface.encodeEventLog(iface.getEvent("TransferApproved")!, [
    dealIdBytes32,
    legIndex,
    transferDigest,
    signer,
    1,
    1,
  ]);
  return { address: VAULT, topics, data, transactionHash: tx, blockNumber: block, blockHash: "0x" + "00".repeat(32) };
}

function dealInput(dealId: string, supplier: Wallet, dealSalt: string) {
  return {
    dealId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    dealSalt,
    legs: [
      {
        legIndex: 0,
        title: "Supply",
        actorAddress: supplier.address,
        actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "1000000",
        approvalThreshold: 1,
        approverAddresses: [supplier.address],
        terms: { po: dealId },
        redactedFieldsForActor: [],
        redactedFieldsForObserver: [],
      },
    ],
  };
}

async function setup() {
  const db: DbClient = await createDbClient(await testDbConfig());
  await runMigrations(db);
  const orig = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  const created = await new DealService(db).createDeal(
    dealInput("DEAL-CHAIN-1", supplier, randomDealSalt()),
    { actorAddress: orig.address, qieId: "buyer.qie" }
  );
  const dealIdBytes32 = created.body.dealIdBytes32 as string;
  const sync = new ChainSyncService(db);
  return { db, sync, dealIdBytes32, supplier, originator: orig };
}

async function dealStatus(db: DbClient): Promise<string> {
  const row = await db.get<{ status: string }>("SELECT status FROM deals WHERE deal_id = ?", ["DEAL-CHAIN-1"]);
  return row!.status;
}

describe("Chain sync security (finding 10)", () => {
  it("reads only blocks at least CHAIN_CONFIRMATIONS deep", async () => {
    const { db, sync } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      const r = await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      expect(r.toBlock).toBe(8);
      expect(Math.max(...chain.getLogsCalls.map((c) => c.toBlock))).toBe(8);
      expect(await sync.getLastSyncedBlock()).toBe(8);
    } finally {
      await db.close();
    }
  });

  it("continues from the stored cursor when the stored block hash still matches", async () => {
    const { db, sync } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      chain.advance(25);
      const r2 = await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      expect(r2.fromBlock).toBe(9);
      expect(chain.getLogsCalls[chain.getLogsCalls.length - 1].fromBlock).toBe(9);
      expect(r2.toBlock).toBe(13);
    } finally {
      await db.close();
    }
  });

  it("rolls back past a reorg, undoes orphaned events, and resyncs the canonical chain", async () => {
    const { db, sync, dealIdBytes32, supplier } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      chain.logs.push(fundedLog(5, dealIdBytes32, "0x" + "11".repeat(32)));
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      expect(await dealStatus(db)).toBe("FUNDED");

      chain.reorg("B", 5, [approvedLog(6, dealIdBytes32, 0, supplier.address, "0x" + "22".repeat(32))]);
      chain.advance(25);
      const r2 = await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });

      expect(r2.fromBlock).toBe(5);
      expect(await dealStatus(db)).toBe("DRAFT");
      const leg = await db.get<{ payload_json: string }>(
        "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = 0",
        ["DEAL-CHAIN-1"]
      );
      const approvals = (JSON.parse(leg!.payload_json) as { transferApprovals: TransferApproval[] }).transferApprovals;
      expect(byDigest(approvals)).toEqual([{ transferDigest: DIGEST_A, approvedBy: [supplier.address.toLowerCase()] }]);
    } finally {
      await db.close();
    }
  });

  it("stops with ChainReorgError and applies nothing when the divergence is deeper than the window", async () => {
    const { db, sync, dealIdBytes32, supplier } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      chain.logs.push(fundedLog(5, dealIdBytes32, "0x" + "11".repeat(32)));
      await pollVaultEvents("unused", VAULT, sync, {
        provider: chain.provider,
        confirmations: 12,
        maxReorgDepth: 2,
      });
      expect(await dealStatus(db)).toBe("FUNDED");

      chain.reorg("B", 3, [approvedLog(4, dealIdBytes32, 0, supplier.address, "0x" + "22".repeat(32))]);
      chain.advance(25);
      await expect(
        pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, maxReorgDepth: 2 })
      ).rejects.toBeInstanceOf(ChainReorgError);

      expect(await dealStatus(db)).toBe("FUNDED");
      expect(await sync.getLastSyncedBlock()).toBe(8);
      const leg = await db.get<{ payload_json: string }>(
        "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = 0",
        ["DEAL-CHAIN-1"]
      );
      expect((JSON.parse(leg!.payload_json) as { transferApprovals?: TransferApproval[] }).transferApprovals ?? []).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("rejects an overlapping poll while another poll is in progress", async () => {
    const { db, sync } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      let release: () => void = () => undefined;
      chain.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      await expect(
        pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 })
      ).rejects.toBeInstanceOf(ChainSyncBusyError);
      chain.gate = null;
      release();
      const r = await first;
      expect(r.toBlock).toBe(8);
    } finally {
      await db.close();
    }
  });
});

// Round 2 (C1-C3): cancel versus chain funding, compliance count source, parallel webhook dispatch.
const EXTRA_SIGNER = "0x3333333333333333333333333333333333333333";

describe("Round 2: cancel versus chain funding (C1)", () => {
  it("a dealFunded event for a deal cancelled in the database sets FUNDED, audits it, and refreshes approval counts", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      await db.run("UPDATE deals SET status = 'CANCELLED' WHERE deal_id = ? AND status = 'DRAFT'", ["DEAL-CHAIN-1"]);
      const chain = new FakeChain("A", 20);
      chain.logs.push(
        fundedLog(5, dealIdBytes32, "0x" + "11".repeat(32)),
        approvedLog(6, dealIdBytes32, 0, supplier.address, "0x" + "21".repeat(32), DIGEST_A)
      );
      const stateReader = { getLegThreshold: async () => 1, getTransferApprovalCount: async () => 1 };
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, stateReader });

      expect(await dealStatus(db)).toBe("FUNDED");
      const audit = await db.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE deal_id = ? AND action = 'DEAL_FUNDED_AFTER_CANCEL'",
        ["DEAL-CHAIN-1"]
      );
      expect(audit).toHaveLength(1);
      const viewer = { actorAddress: originator.address, qieId: "buyer.qie" };
      const view = await new DealService(db).getScopedView("DEAL-CHAIN-1", viewer);
      expect(view.legs[0].transferApprovals[0].approvedByCount).toBe(1);
    } finally {
      await db.close();
    }
  });
});

describe("Ledger block numbers", () => {
  it("files each event at its own block, not at the batch's last block", async () => {
    const { db, sync, dealIdBytes32 } = await setup();
    try {
      await sync.applyEventBatch({
        toBlock: 50,
        dealFunded: [{ dealIdBytes32, txHash: "0x" + "51".repeat(32), blockNumber: 7 }],
        transferApproved: [],
        noteSpent: [],
        encryptedNotes: [],
        dealRefunded: [],
      });
      const rows = await db.query<{ block_number: number }>("SELECT block_number FROM chain_event_ledger WHERE kind = 'dealFunded'");
      expect(rows.map((r) => Number(r.block_number))).toEqual([7]);
    } finally {
      await db.close();
    }
  });

  it("refuses an event that has no block number instead of using the batch's last block", async () => {
    const { db, sync, dealIdBytes32 } = await setup();
    try {
      await expect(
        sync.applyEventBatch({
          toBlock: 50,
          dealFunded: [{ dealIdBytes32, txHash: "0x" + "52".repeat(32) } as never],
          transferApproved: [],
          noteSpent: [],
          encryptedNotes: [],
          dealRefunded: [],
        })
      ).rejects.toThrow(/block number/);
      const rows = await db.query("SELECT 1 FROM chain_event_ledger");
      expect(rows).toHaveLength(0);
    } finally {
      await db.close();
    }
  });
});

describe("Round 2: compliance approval count (C2)", () => {
  it("the report and the scoped view show the vault count after a revocation, not the approval history length", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      chain.logs.push(
        fundedLog(5, dealIdBytes32, "0x" + "11".repeat(32)),
        approvedLog(6, dealIdBytes32, 0, supplier.address, "0x" + "21".repeat(32), DIGEST_A),
        approvedLog(7, dealIdBytes32, 0, EXTRA_SIGNER, "0x" + "22".repeat(32), DIGEST_A)
      );
      // One of the two approvers was revoked on chain, so the vault count is 1 while the ledger holds 2.
      const stateReader = { getLegThreshold: async () => 1, getTransferApprovalCount: async () => 1 };
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, stateReader });

      const viewer = { actorAddress: originator.address, qieId: "buyer.qie" };
      const view = await new DealService(db).getScopedView("DEAL-CHAIN-1", viewer);
      expect(view.legs[0].transferApprovals[0].approvedByCount).toBe(1);

      const report = await new ComplianceService(db, {}).generateComplianceReport(
        "DEAL-CHAIN-1",
        viewer,
        new DealService(db)
      );
      const legs = report.authorizedLegs as Array<{ transferApprovals: unknown }>;
      expect(legs[0].transferApprovals).toEqual([{ transferDigest: DIGEST_A, approvedByCount: 1 }]);
    } finally {
      await db.close();
    }
  });
});

describe("Round 2: parallel webhook dispatch (C3)", () => {
  it("dispatches the notifications for one event in parallel after commit", async () => {
    const { db, dealIdBytes32, supplier } = await setup();
    try {
      const calls: string[] = [];
      const webhook = {
        async dispatchEvent(_owner: string, event: string) {
          calls.push(event);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return { sent: 1, failed: 0 };
        },
      };
      const sync = new ChainSyncService(db, webhook as never);
      const approval = (signer: string, tx: string) => ({
        dealIdBytes32,
        legIndex: 0,
        transferDigest: DIGEST_A,
        signer,
        txHash: tx,
        logIndex: 0,
        blockNumber: 6,
      });
      const started = Date.now();
      await sync.applyEventBatch({
        toBlock: 10,
        dealFunded: [],
        transferApproved: [
          approval(supplier.address, "0x" + "41".repeat(32)),
          approval(EXTRA_SIGNER, "0x" + "42".repeat(32)),
          approval("0x4444444444444444444444444444444444444444", "0x" + "43".repeat(32)),
        ],
        noteSpent: [],
        encryptedNotes: [],
        dealRefunded: [],
      });
      const elapsed = Date.now() - started;
      expect(calls).toEqual(["leg.approved", "leg.approved", "leg.approved"]);
      expect(elapsed).toBeLessThan(2000);
    } finally {
      await db.close();
    }
  });
});

describe("Per-transfer approvals", () => {
  const OTHER = "0x2222222222222222222222222222222222222222";
  const approval = (dealIdBytes32: string, transferDigest: string, signer: string, tx: string, blockNumber: number) => ({
    dealIdBytes32,
    legIndex: 0,
    transferDigest,
    signer,
    txHash: tx,
    blockNumber,
  });
  const batch = (transferApproved: ChainEvents["transferApproved"]): ChainEventBatch => ({
    toBlock: 10,
    dealFunded: [],
    transferApproved,
    noteSpent: [],
    encryptedNotes: [],
    dealRefunded: [],
  });
  const viewer = (originator: Wallet) => ({ actorAddress: originator.address, qieId: "buyer.qie" });
  const readApprovals = async (db: DbClient, originator: Wallet) =>
    byDigest((await new DealService(db).getScopedView("DEAL-CHAIN-1", viewer(originator))).legs[0].transferApprovals);

  it("(a) one signer approving two transfers shows both digests on the leg", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      await sync.applyEventBatch(
        batch([
          approval(dealIdBytes32, DIGEST_A, supplier.address, "0x" + "31".repeat(32), 6),
          approval(dealIdBytes32, DIGEST_B, supplier.address, "0x" + "32".repeat(32), 7),
        ])
      );
      const me = supplier.address.toLowerCase();
      expect(await readApprovals(db, originator)).toEqual([
        { transferDigest: DIGEST_A, approvedBy: [me] },
        { transferDigest: DIGEST_B, approvedBy: [me] },
      ]);

      const report = await new ComplianceService(db, {}).generateComplianceReport(
        "DEAL-CHAIN-1",
        viewer(originator),
        new DealService(db)
      );
      const legs = report.authorizedLegs as Array<{ transferApprovals: unknown }>;
      expect(legs[0].transferApprovals).toEqual([
        { transferDigest: DIGEST_A, approvedByCount: 1 },
        { transferDigest: DIGEST_B, approvedByCount: 1 },
      ]);
    } finally {
      await db.close();
    }
  });

  it("(b) the same signer approving the same transfer twice is counted once", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      await sync.applyEventBatch(
        batch([
          approval(dealIdBytes32, DIGEST_A, supplier.address, "0x" + "31".repeat(32), 6),
          approval(dealIdBytes32, DIGEST_A, supplier.address.toLowerCase(), "0x" + "33".repeat(32), 8),
        ])
      );
      expect(await readApprovals(db, originator)).toEqual([
        { transferDigest: DIGEST_A, approvedBy: [supplier.address.toLowerCase()] },
      ]);
    } finally {
      await db.close();
    }
  });

  it("(c) reorg undo removes only that signer's approval of the orphaned transfer", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      const chain = new FakeChain("A", 20);
      chain.logs.push(
        fundedLog(5, dealIdBytes32, "0x" + "11".repeat(32)),
        approvedLog(6, dealIdBytes32, 0, supplier.address, "0x" + "21".repeat(32), DIGEST_A),
        approvedLog(6, dealIdBytes32, 0, OTHER, "0x" + "22".repeat(32), DIGEST_B),
        approvedLog(7, dealIdBytes32, 0, supplier.address, "0x" + "23".repeat(32), DIGEST_B)
      );
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
      expect(await readApprovals(db, originator)).toHaveLength(2);

      // Block 7 is orphaned and not re-emitted on the new fork.
      chain.reorg("B", 7, []);
      chain.advance(25);
      await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });

      expect(await readApprovals(db, originator)).toEqual([
        { transferDigest: DIGEST_A, approvedBy: [supplier.address.toLowerCase()] },
        { transferDigest: DIGEST_B, approvedBy: [OTHER] },
      ]);
    } finally {
      await db.close();
    }
  });

  it("(d) a legacy stored leg without transferApprovals reads as empty and accepts new approvals", async () => {
    const { db, sync, dealIdBytes32, supplier, originator } = await setup();
    try {
      const row = await db.get<{ payload_json: string }>(
        "SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = 0",
        ["DEAL-CHAIN-1"]
      );
      const legacy = JSON.parse(row!.payload_json) as Record<string, unknown>;
      delete legacy.transferApprovals;
      await db.run("UPDATE deal_legs SET payload_json = ? WHERE deal_id = ? AND leg_index = 0", [
        JSON.stringify(legacy),
        "DEAL-CHAIN-1",
      ]);
      expect(await readApprovals(db, originator)).toEqual([]);

      await sync.applyEventBatch(batch([approval(dealIdBytes32, DIGEST_A, supplier.address, "0x" + "31".repeat(32), 6)]));
      expect(await readApprovals(db, originator)).toEqual([
        { transferDigest: DIGEST_A, approvedBy: [supplier.address.toLowerCase()] },
      ]);
    } finally {
      await db.close();
    }
  });
});
