import { describe, expect, it, vi } from "vitest";
import { Interface, getAddress, id, type Log } from "ethers";
import { TOPIC, VAULT_READ_ABI, decodeVaultLogs } from "./vaultRead";
import { SCAN_CHUNK_BLOCKS, chunkRanges, scanVaultLogs, type LogFilter } from "./discovery";

const VAULT = "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b";
const DEAL_ID = "0x" + "12".repeat(32);
const ORIGINATOR = "0x" + "aa".repeat(20);
const DEAL_ROOT = "0x" + "34".repeat(32);
const COMMITMENT = "0x" + "56".repeat(32);
const TX_HASH = "0x" + "78".repeat(32);
const iface = new Interface(VAULT_READ_ABI);

const fakeLog = (blockNumber: number) =>
  ({ blockNumber, transactionHash: TX_HASH, topics: [TOPIC.DealFunded], data: "0x" }) as unknown as Log;

/** A stand-in for eth_getLogs. Returns the logs whose block is in the requested range. Calls listed in `failures` (by fromBlock) throw that many times. */
function fakeGetLogs(logs: Log[], failures: Record<number, number> = {}) {
  const getLogs = vi.fn(async (filter: LogFilter) => {
    if ((failures[filter.fromBlock] ?? 0) > 0) {
      failures[filter.fromBlock]--;
      throw new Error("rpc timeout");
    }
    return logs.filter((log) => log.blockNumber >= filter.fromBlock && log.blockNumber <= filter.toBlock);
  });
  return { getLogs };
}

describe("chunkRanges", () => {
  it("uses 10,000-block chunks", () => {
    expect(SCAN_CHUNK_BLOCKS).toBe(10_000);
  });

  it("splits a span into inclusive ranges that each start one block after the last ends", () => {
    expect(chunkRanges(0, 24_999)).toEqual([
      { fromBlock: 0, toBlock: 9_999 },
      { fromBlock: 10_000, toBlock: 19_999 },
      { fromBlock: 20_000, toBlock: 24_999 },
    ]);
  });

  it("adds no empty range when the span is an exact multiple of the chunk size", () => {
    expect(chunkRanges(0, 19_999)).toEqual([
      { fromBlock: 0, toBlock: 9_999 },
      { fromBlock: 10_000, toBlock: 19_999 },
    ]);
  });

  it("returns no ranges when fromBlock is above toBlock", () => {
    expect(chunkRanges(5, 4)).toEqual([]);
  });
});

describe("TOPIC", () => {
  it("is the keccak hash of each event signature in IConfidentialDealVault", () => {
    expect(TOPIC.DealFunded).toBe(id("DealFunded(bytes32,address,bytes32,uint256,uint8,uint64)"));
    expect(TOPIC.MandateGranted).toBe(id("MandateGranted(bytes32,address,uint256,uint256,uint64)"));
    expect(TOPIC.EncryptedNoteCreated).toBe(id("EncryptedNoteCreated(bytes32,uint8,bytes32,bytes)"));
  });
});

describe("decodeVaultLogs", () => {
  it("decodes one event of each kind, with its block and transaction", () => {
    const funded = iface.encodeEventLog("DealFunded", [DEAL_ID, ORIGINATOR, DEAL_ROOT, 10_000_000_000n, 2, 1_800_000_000]);
    const granted = iface.encodeEventLog("MandateGranted", [DEAL_ID, ORIGINATOR, 1n, 6_000_000n, 1_800_000_000]);
    const note = iface.encodeEventLog("EncryptedNoteCreated", [DEAL_ID, 1, COMMITMENT, "0x1234"]);
    const logs = [funded, granted, note].map(
      (event, i) => ({ ...event, blockNumber: 10_000 + i, transactionHash: TX_HASH }) as unknown as Log,
    );
    const decoded = decodeVaultLogs(logs);
    expect(decoded.funded).toEqual([
      {
        dealId: DEAL_ID,
        originator: getAddress(ORIGINATOR),
        dealRoot: DEAL_ROOT,
        totalFunded: "10000000000",
        legCount: 2,
        expiresAt: 1_800_000_000,
        blockNumber: 10_000,
        txHash: TX_HASH,
      },
    ]);
    expect(decoded.grants).toEqual([
      {
        dealId: DEAL_ID,
        actor: getAddress(ORIGINATOR),
        legMask: "1",
        maxAmount: "6000000",
        expiresAt: 1_800_000_000,
        blockNumber: 10_001,
        txHash: TX_HASH,
      },
    ]);
    expect(decoded.notes).toEqual([
      { dealId: DEAL_ID, legIndex: 1, commitment: COMMITMENT, encryptedNote: "0x1234", blockNumber: 10_002, txHash: TX_HASH },
    ]);
  });

  it("ignores logs that are not events it reads", () => {
    const revoked = { topics: [id("MandateRevoked(bytes32,address)")], data: "0x", blockNumber: 1, transactionHash: TX_HASH } as unknown as Log;
    expect(decodeVaultLogs([revoked])).toEqual({ notes: [], funded: [], grants: [] });
  });
});

describe("scanVaultLogs", () => {
  it("asks only for the topics it is given", async () => {
    const calls: LogFilter[] = [];
    const getLogs = async (filter: LogFilter) => {
      calls.push(filter);
      return [];
    };
    await scanVaultLogs({ vault: VAULT, fromBlock: 0, toBlock: 9_999, getLogs, eventTopics: [TOPIC.EncryptedNoteCreated] });
    expect(calls.map((f) => f.topics)).toEqual([[[TOPIC.EncryptedNoteCreated]]]);
  });
  it("sends one request per chunk, with the three event topics ORed in topic 0", async () => {
    const { getLogs } = fakeGetLogs([]);
    await scanVaultLogs({ vault: VAULT, fromBlock: 0, toBlock: 24_999, getLogs });
    const topics = [[TOPIC.DealFunded, TOPIC.MandateGranted, TOPIC.EncryptedNoteCreated]];
    expect(getLogs.mock.calls.map(([filter]) => filter)).toEqual([
      { address: VAULT, topics, fromBlock: 0, toBlock: 9_999 },
      { address: VAULT, topics, fromBlock: 10_000, toBlock: 19_999 },
      { address: VAULT, topics, fromBlock: 20_000, toBlock: 24_999 },
    ]);
  });

  it("retries a chunk that fails once, and reports no gap", async () => {
    const { getLogs } = fakeGetLogs([fakeLog(12_000)], { 10_000: 1 });
    const result = await scanVaultLogs({ vault: VAULT, fromBlock: 0, toBlock: 24_999, getLogs });
    expect(result.failedRanges).toEqual([]);
    expect(result.logs.map((log) => log.blockNumber)).toEqual([12_000]);
    expect(getLogs).toHaveBeenCalledTimes(4);
  });

  it("reports a chunk that keeps failing, and still returns the other chunks' logs", async () => {
    const { getLogs } = fakeGetLogs([fakeLog(5_000), fakeLog(25_000)], { 10_000: Infinity });
    const result = await scanVaultLogs({ vault: VAULT, fromBlock: 0, toBlock: 29_999, getLogs });
    expect(result.failedRanges).toEqual([{ fromBlock: 10_000, toBlock: 19_999 }]);
    expect(result.logs.map((log) => log.blockNumber)).toEqual([5_000, 25_000]);
    expect(getLogs.mock.calls.filter(([filter]) => filter.fromBlock === 10_000)).toHaveLength(3);
  });

  it("returns a log on the last block of a chunk and one on the first block of the next, each once", async () => {
    const { getLogs } = fakeGetLogs([fakeLog(9_999), fakeLog(10_000)]);
    const result = await scanVaultLogs({ vault: VAULT, fromBlock: 0, toBlock: 19_999, getLogs });
    expect(result.logs.map((log) => log.blockNumber)).toEqual([9_999, 10_000]);
  });

  it("reports progress after each chunk", async () => {
    const { getLogs } = fakeGetLogs([]);
    const progress: [number, number][] = [];
    await scanVaultLogs({
      vault: VAULT,
      fromBlock: 0,
      toBlock: 24_999,
      getLogs,
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});
