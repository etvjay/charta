import { describe, it, expect, afterEach, vi } from "vitest";
import { Interface, Wallet, AbiCoder, keccak256, toUtf8Bytes, id, zeroPadValue, toBeHex } from "ethers";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { ChainSyncService } from "../src/services/chainSyncService.js";
import type { WebhookService } from "../src/services/webhookService.js";
import { DealService } from "../src/services/dealService.js";
import { EvmRelayerAdapter, pollVaultEvents, VAULT_ABI } from "../src/adapters/evmRelayerAdapter.js";
import { randomDealSalt } from "../src/crypto/dealId.js";
import { testDbConfig } from "./helpers/db.js";

const VAULT = "0x" + "ee".repeat(20);
const ROOT = "0x" + "77".repeat(32);
const DIGEST = "0x" + "a1".repeat(32);
const iface = new Interface(VAULT_ABI);
const openDbs: DbClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (openDbs.length) await openDbs.pop()!.close();
});

/** Fake chain: canonical hash per height, vault logs, chain id. No RPC. */
interface FakeLog {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
  blockNumber: number;
  blockHash: string;
  index: number;
}

class ChainFake {
  head: number;
  tag: string;
  forkAt = Number.POSITIVE_INFINITY;
  forkTag = "";
  logs: FakeLog[] = [];
  chainId = 1983;
  getLogsCalls = 0;
  getNetworkCalls = 0;
  constructor(tag: string, head: number) {
    this.tag = tag;
    this.head = head;
  }
  hash(n: number) {
    return keccak256(toUtf8Bytes(`${n >= this.forkAt ? this.forkTag : this.tag}:${n}`));
  }
  advance(head: number) {
    this.head = head;
  }
  /** Blocks from `from` upward get new hashes and logs. Blocks below `from` are unchanged. */
  reorg(tag: string, from: number, newLogs: FakeLog[]) {
    this.forkAt = from;
    this.forkTag = tag;
    this.logs = this.logs.filter((l) => l.blockNumber < from).concat(newLogs);
  }
  get provider() {
    return {
      getBlockNumber: async () => this.head,
      getBlock: async (n: number) => (n <= this.head ? { number: n, hash: this.hash(n) } : null),
      getLogs: async (f: { fromBlock: number; toBlock: number }) => {
        this.getLogsCalls += 1;
        return this.logs.filter((l) => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock);
      },
      getNetwork: async () => {
        this.getNetworkCalls += 1;
        return { chainId: BigInt(this.chainId) };
      },
    };
  }
}

function eventLog(name: string, args: unknown[], block: number, tx: string, index: number): FakeLog {
  const { topics, data } = iface.encodeEventLog(iface.getEvent(name)!, args);
  return { address: VAULT, topics, data, transactionHash: tx, blockNumber: block, blockHash: "0x" + "00".repeat(32), index };
}

function fundedLog(block: number, dealIdBytes32: string, tx: string, index = 0) {
  return eventLog("DealFunded", [dealIdBytes32, Wallet.createRandom().address, ROOT, 1000000n, 1, 9999999999], block, tx, index);
}

function approvedLog(block: number, dealIdBytes32: string, legIndex: number, signer: string, tx: string, index: number, digest = DIGEST) {
  return eventLog("TransferApproved", [dealIdBytes32, legIndex, digest, signer, 1, 1], block, tx, index);
}

/** NoteSpent exactly as the vault emits it: indexed dealId and legIndex, then the nullifier in data. */
function noteSpentLogRaw(block: number, dealIdBytes32: string, legIndex: number, nullifier: string, tx: string, index: number): FakeLog {
  return {
    address: VAULT,
    topics: [id("NoteSpent(bytes32,uint8,bytes32)"), dealIdBytes32, zeroPadValue(toBeHex(legIndex), 32)],
    data: AbiCoder.defaultAbiCoder().encode(["bytes32"], [nullifier]),
    transactionHash: tx,
    blockNumber: block,
    blockHash: "0x" + "00".repeat(32),
    index,
  };
}

function dealInput(dealId: string, supplier: Wallet, thresholdDeclared = 1) {
  return {
    dealId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    dealSalt: randomDealSalt(),
    legs: [
      {
        legIndex: 0,
        title: "Supply",
        actorAddress: supplier.address,
        actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "1000000",
        approvalThreshold: thresholdDeclared,
        approverAddresses: [supplier.address],
        terms: { po: dealId },
        redactedFieldsForActor: [],
        redactedFieldsForObserver: [],
      },
    ],
  };
}

async function setup(dealIds: string[] = ["DEAL-CHAIN-1"], webhook?: unknown) {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  await runMigrations(db);
  const orig = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  const service = new DealService(db);
  const ids: string[] = [];
  for (const dealId of dealIds) {
    const created = await service.createDeal(dealInput(dealId, supplier), { actorAddress: orig.address, qieId: "buyer.qie" });
    ids.push(created.body.dealIdBytes32 as string);
  }
  const sync = new ChainSyncService(db, webhook as WebhookService | undefined);
  const viewer = { actorAddress: orig.address, qieId: "buyer.qie" };
  return { db, sync, ids, supplier, orig, viewer, service };
}

async function dealStatus(db: DbClient, dealId = "DEAL-CHAIN-1") {
  return (await db.get<{ status: string }>("SELECT status FROM deals WHERE deal_id = ?", [dealId]))!.status;
}

async function legApprovals(db: DbClient, dealId = "DEAL-CHAIN-1") {
  const row = await db.get<{ payload_json: string }>("SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = 0", [dealId]);
  return (JSON.parse(row!.payload_json) as { transferApprovals?: Array<{ transferDigest: string; approvedBy: string[] }> }).transferApprovals ?? [];
}

describe("D-1: NoteSpent uses the vault signature", () => {
  it("a NoteSpent log emitted by the vault (no commitment in the event) settles a one-leg deal", async () => {
    const { db, sync, ids, supplier } = await setup();
    const nullifier = "0x" + "44".repeat(32);
    const chain = new ChainFake("A", 20);
    chain.logs.push(noteSpentLogRaw(5, ids[0], 0, nullifier, "0x" + "55".repeat(32), 0));
    await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
    expect(await dealStatus(db)).toBe("SETTLED");
    const leg = await db.get<{ payload_json: string }>("SELECT payload_json FROM deal_legs WHERE deal_id = ? AND leg_index = 0", ["DEAL-CHAIN-1"]);
    expect(JSON.parse(leg!.payload_json).settledTxHash).toBe("0x" + "55".repeat(32));
    void supplier;
  });
});

describe("D-8: approval state mirrors the vault", () => {
  it("refreshes the displayed threshold and approval count on each poll; a revoked signer drops out of the count", async () => {
    const { db, sync, ids, supplier, viewer, service } = await setup();
    const S1 = supplier.address;
    const S2 = Wallet.createRandom().address;
    const chain = new ChainFake("A", 20);
    chain.logs.push(fundedLog(5, ids[0], "0x" + "11".repeat(32), 0));
    chain.logs.push(approvedLog(6, ids[0], 0, S1, "0x" + "21".repeat(32), 0));
    chain.logs.push(approvedLog(7, ids[0], 0, S2, "0x" + "22".repeat(32), 0));
    const reader = {
      threshold: 2,
      counts: { [DIGEST.toLowerCase()]: 2 } as Record<string, number>,
      async getLegThreshold() {
        return this.threshold;
      },
      async getTransferApprovalCount(_d: string, _l: number, digest: string) {
        return this.counts[digest.toLowerCase()] ?? 0;
      },
    };

    await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, stateReader: reader } as never);
    const first = await service.getScopedView("DEAL-CHAIN-1", viewer);
    expect(first.legs[0].approvalThreshold).toBe(2);
    expect(first.legs[0].declaredThreshold).toBe(1);
    expect(first.legs[0].transferApprovals[0].approvedByCount).toBe(2);

    // S2 is revoked on chain. The next poll must show one approval.
    reader.counts[DIGEST.toLowerCase()] = 1;
    chain.advance(25);
    await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, stateReader: reader } as never);
    const second = await service.getScopedView("DEAL-CHAIN-1", viewer);
    expect(second.legs[0].transferApprovals[0].approvedByCount).toBe(1);
    expect(await dealStatus(db)).toBe("FUNDED");
  });

  it("a failed vault read keeps the stored values and does not fail the poll", async () => {
    const { sync, ids, viewer, service } = await setup();
    const chain = new ChainFake("A", 20);
    chain.logs.push(fundedLog(5, ids[0], "0x" + "11".repeat(32), 0));
    const reader = {
      async getLegThreshold() {
        throw new Error("rpc down");
      },
      async getTransferApprovalCount() {
        throw new Error("rpc down");
      },
    };
    const r = await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, stateReader: reader } as never);
    expect(r.toBlock).toBe(8);
    const view = await service.getScopedView("DEAL-CHAIN-1", viewer);
    expect(view.legs[0].approvalThreshold).toBe(1);
  });

  it("EvmRelayerAdapter exposes the vault reads through its injected chain", async () => {
    const chain = {
      relayerAddress: "0x" + "9a".repeat(20),
      getBalance: async () => 0n,
      estimateGas: async () => 0n,
      send: async () => {
        throw new Error("unused");
      },
      readLegThreshold: async () => 2,
      readTransferApprovalCount: async () => 1,
    };
    const adapter = new EvmRelayerAdapter("unused", VAULT, "0x" + "01".repeat(32), { chain: chain as never });
    expect(await adapter.getLegThreshold("0x" + "12".repeat(32), 0)).toBe(2);
    expect(await adapter.getTransferApprovalCount("0x" + "12".repeat(32), 0, DIGEST)).toBe(1);
  });
});

describe("D-10: approval dedupe and undo are per log", () => {
  it("the same log delivered twice is applied once", async () => {
    const calls: string[] = [];
    const webhook = {
      async dispatchEvent(_owner: string, event: string) {
        calls.push(event);
        return { sent: 0, failed: 0 };
      },
    };
    const { db, sync, ids, supplier } = await setup(["DEAL-CHAIN-1"], webhook);
    const approval = { dealIdBytes32: ids[0], legIndex: 0, transferDigest: DIGEST, signer: supplier.address, txHash: "0x" + "21".repeat(32), logIndex: 0, blockNumber: 6 };
    await sync.applyEventBatch({
      toBlock: 10,
      dealFunded: [],
      transferApproved: [approval, { ...approval }],
      noteSpent: [],
      encryptedNotes: [],
      dealRefunded: [],
    });
    const approvals = await legApprovals(db);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].approvedBy).toHaveLength(1);
    expect(calls.filter((e) => e === "leg.approved")).toHaveLength(1);
  });

  it("undoing a later duplicate approval keeps the earlier valid approval", async () => {
    const { db, sync, ids, supplier } = await setup();
    const chain = new ChainFake("A", 20);
    chain.logs.push(
      fundedLog(5, ids[0], "0x" + "11".repeat(32), 0),
      approvedLog(6, ids[0], 0, supplier.address, "0x" + "21".repeat(32), 0),
      approvedLog(7, ids[0], 0, supplier.address, "0x" + "23".repeat(32), 1)
    );
    await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
    expect((await legApprovals(db))[0].approvedBy).toHaveLength(1);

    // Block 7 (the later duplicate) is orphaned and not re-emitted.
    chain.reorg("B", 7, []);
    chain.advance(25);
    await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12 });
    const approvals = await legApprovals(db);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].approvedBy.map((a) => a.toLowerCase())).toEqual([supplier.address.toLowerCase()]);
  });
});

describe("D-12: chain id check before each poll", () => {
  it("throws a clear error on a chain id mismatch and writes nothing", async () => {
    const { db, sync, ids } = await setup();
    const chain = new ChainFake("A", 20);
    chain.chainId = 1;
    chain.logs.push(fundedLog(5, ids[0], "0x" + "11".repeat(32), 0));
    await expect(
      pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, expectedChainId: 1983 } as never)
    ).rejects.toThrow(/chain id/i);
    expect(await sync.getLastSyncedBlock()).toBe(0);
    expect(await dealStatus(db)).toBe("DRAFT");
    expect((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM chain_event_ledger"))!.n).toBe(0);
    expect((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM chain_sync_checkpoints"))!.n).toBe(0);
  });

  it("proceeds when the chain id matches", async () => {
    const { sync, ids } = await setup();
    const chain = new ChainFake("A", 20);
    chain.logs.push(fundedLog(5, ids[0], "0x" + "11".repeat(32), 0));
    const r = await pollVaultEvents("unused", VAULT, sync, { provider: chain.provider, confirmations: 12, expectedChainId: 1983 } as never);
    expect(r.toBlock).toBe(8);
    expect(chain.getNetworkCalls).toBeGreaterThan(0);
  });
});

describe("D-15: one failing dispatch does not stop later notifications", () => {
  it("continues dispatching after a webhook dispatch throws", async () => {
    const calls: string[] = [];
    let first = true;
    const webhook = {
      async dispatchEvent(_owner: string, event: string, payload: Record<string, unknown>) {
        if (first) {
          first = false;
          throw new Error("delivery store unavailable");
        }
        calls.push(String(payload.dealId));
        return { sent: 1, failed: 0 };
      },
    };
    const { sync, ids } = await setup(["DEAL-CHAIN-A", "DEAL-CHAIN-B"], webhook);
    const result = await sync.applyEventBatch({
      toBlock: 10,
      dealFunded: [
        { dealIdBytes32: ids[0], txHash: "0x" + "11".repeat(32), blockNumber: 5 },
        { dealIdBytes32: ids[1], txHash: "0x" + "12".repeat(32), blockNumber: 6 },
      ],
      transferApproved: [],
      noteSpent: [],
      encryptedNotes: [],
      dealRefunded: [],
    });
    expect(result.updatedDeals).toBe(2);
    expect(calls).toEqual(["DEAL-CHAIN-B"]);
  });
});
