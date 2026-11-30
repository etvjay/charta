import type { Log } from "ethers";
import { TOPIC } from "./vaultRead";

export interface BlockRange {
  fromBlock: number;
  toBlock: number;
}

export interface LogFilter {
  address: string;
  topics: (string | string[])[];
  fromBlock: number;
  toBlock: number;
}

/** Blocks per eth_getLogs request. The QIE RPCs answer at most 10,000 blocks at a time. */
export const SCAN_CHUNK_BLOCKS = 10_000;

/** Inclusive ranges of at most `size` blocks. Each range starts one block after the previous range ends. */
export function chunkRanges(fromBlock: number, toBlock: number, size = SCAN_CHUNK_BLOCKS): BlockRange[] {
  const ranges: BlockRange[] = [];
  for (let start = fromBlock; start <= toBlock; start += size) {
    ranges.push({ fromBlock: start, toBlock: Math.min(start + size - 1, toBlock) });
  }
  return ranges;
}

/**
 * Reads the vault's three event kinds with one request per chunk. A chunk that still fails after `attempts`
 * is reported in failedRanges, so the caller can show the gap. The other chunks still return their logs.
 */
export async function scanVaultLogs(input: {
  vault: string;
  fromBlock: number;
  toBlock: number;
  getLogs: (filter: LogFilter) => Promise<Log[]>;
  attempts?: number;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ logs: Log[]; failedRanges: BlockRange[] }> {
  const { vault, getLogs, attempts = 3, onProgress } = input;
  const topics = [[TOPIC.DealFunded, TOPIC.MandateGranted, TOPIC.EncryptedNoteCreated]];
  const ranges = chunkRanges(input.fromBlock, input.toBlock);
  const logs: Log[] = [];
  const failedRanges: BlockRange[] = [];
  for (const [index, range] of ranges.entries()) {
    let fetched: Log[] | undefined;
    for (let attempt = 0; attempt < attempts && fetched === undefined; attempt++) {
      try {
        fetched = await getLogs({ address: vault, topics, ...range });
      } catch {
        // Try again. A chunk that keeps failing is reported in failedRanges below.
      }
    }
    if (fetched === undefined) failedRanges.push(range);
    else logs.push(...fetched);
    onProgress?.(index + 1, ranges.length);
  }
  return { logs, failedRanges };
}
