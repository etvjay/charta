import { Contract, SigningKey, type Log } from "ethers";
import { withReadRace, withReadRetry, type ReadNetwork } from "../chain/readRpc";
import type { ChainConfig } from "../chain/vault";
import { scanVaultLogs, type BlockRange, type LogFilter } from "./discovery";
import { fetchNoteIndex, noteIndexBaseUrl, type IndexCoverage, type IndexedNote, type NoteIndex } from "./indexClient";
import { findIncomingNotes, type IncomingNote } from "./incoming";
import { checkPublishedKey, type PublishedKeyCheck } from "./registry";
import type { Note } from "./notes";
import { TOPIC, VAULT_READ_ABI, decodeVaultLogs, type DecodedFunded, type DecodedGrant } from "./vaultRead";

export interface ClaimDeal {
  originator: string;
  remainingBalance: bigint;
  expiresAt: number;
  cancelled: boolean;
}

export interface ClaimMandate {
  legMask: bigint;
  maxAmount: bigint;
  spentAmount: bigint;
  expiresAt: bigint;
  revoked: boolean;
}

export type ClaimStatus = { claimable: true } | { claimable: false; reason: string };

export interface ClaimRow {
  note: IncomingNote;
  status: ClaimStatus;
}

/** The chain reads the claims page makes. The page builds one from RPC, and tests build one from fixtures. */
export interface ClaimReader {
  head(): Promise<number>;
  getLogs(filter: LogFilter): Promise<Log[]>;
  isCommitmentActive(dealId: string, commitment: string): Promise<boolean>;
  isNullifierSpent(nullifier: string): Promise<boolean>;
  getDeal(dealId: string): Promise<ClaimDeal>;
  getMandate(dealId: string, actor: string): Promise<ClaimMandate>;
  /** What the registry shows for this wallet, against the note key it derives now. A failed read rejects. */
  publishedKeyCheck(wallet: string, derivedPublicKey: string): Promise<PublishedKeyCheck>;
  /** The note index, from `fromBlock` on. Null when it cannot be read, and the scan then reads the chain. */
  noteIndex(fromBlock: number): Promise<NoteIndex | null>;
}

/** What the page keeps between refreshes, in session state. A scan resumes after `scannedTo`. */
export interface ClaimScan {
  chainId: number;
  /** The wallet and note key this scan decrypts for. A note is found only with its key, so another owner starts over. */
  owner: string;
  /** The last block the scan treats as fully read. It trails the head by one block. Null before the first scan. */
  scannedTo: number | null;
  /** Ranges that could not be read. The next refresh reads them again. */
  failedRanges: BlockRange[];
  funded: DecodedFunded[];
  grants: DecodedGrant[];
  /** Incoming notes. Each refresh checks that they are still active and unspent. */
  notes: IncomingNote[];
}

const blocked = (reason: string): ClaimStatus => ({ claimable: false, reason });

/** Whether this wallet can claim this note now. The checks run in order, and the first one that fails gives the reason. */
export function claimStatus({
  note,
  wallet,
  deal,
  mandate,
  nowSeconds,
}: {
  note: Note;
  wallet: string;
  deal: Pick<ClaimDeal, "expiresAt" | "cancelled">;
  mandate: ClaimMandate;
  nowSeconds: number;
}): ClaimStatus {
  if (wallet.toLowerCase() !== note.stealthAddress.toLowerCase()) return blocked("Switch to the wallet this note was sent to.");
  if (deal.cancelled) return blocked("This deal was cancelled.");
  if (nowSeconds > deal.expiresAt) return blocked("This deal has expired.");
  if (mandate.expiresAt === 0n) return blocked("The sender has not granted you a right to claim this note.");
  if (mandate.revoked) return blocked("The sender revoked your right to claim. Ask them to grant it again.");
  if (BigInt(nowSeconds) > mandate.expiresAt) return blocked("Your right to claim has expired. Ask the sender to grant it again.");
  if (((mandate.legMask >> BigInt(note.legIndex)) & 1n) === 0n) {
    return blocked("Your right to claim does not cover this leg. Ask the sender to grant it again.");
  }
  if (mandate.spentAmount + BigInt(note.amountBaseUnits) > mandate.maxAmount) {
    return blocked("This note is above your claim limit. Ask the sender to grant a new limit.");
  }
  return { claimable: true };
}

/**
 * Splits claim rows into the notes this wallet made for itself and the notes it can claim. A note is the wallet's own
 * when it is addressed to the wallet on a deal the wallet originated: the change note a split returns to its sender.
 * A note whose deal is not in the scan stays a claim, so no note is hidden for want of its deal.
 */
export function splitOwnNotes(
  rows: ClaimRow[],
  funded: Pick<DecodedFunded, "dealId" | "originator">[],
  wallet: string
): { own: IncomingNote[]; forYou: ClaimRow[] } {
  const me = wallet.toLowerCase();
  const originators = new Map(funded.map((deal) => [deal.dealId.toLowerCase(), deal.originator.toLowerCase()]));
  const own: IncomingNote[] = [];
  const forYou: ClaimRow[] = [];
  for (const row of rows) {
    const { dealId, stealthAddress } = row.note.note;
    if (stealthAddress.toLowerCase() === me && originators.get(dealId.toLowerCase()) === me) own.push(row.note);
    else forYou.push(row);
  }
  return { own, forYou };
}

export function emptyClaimScan(chainId: number, owner: string): ClaimScan {
  return { chainId, owner, scannedTo: null, failedRanges: [], funded: [], grants: [], notes: [] };
}

/**
 * Brings a claim scan up to date. It rereads the failed ranges and the blocks after the last scan, rechecks
 * each known note, and reads each deal and this wallet's grant once per refresh. A scan made for another
 * wallet or note key starts over from the deploy block, because a note is found only with the key it was
 * encrypted to. A failed chain read throws, so the caller can show the error and keep its earlier scan.
 */
export async function refreshClaims({
  reader,
  chain,
  wallet,
  noteKeyPrivateKey,
  nowSeconds,
  scan,
}: {
  reader: ClaimReader;
  chain: Pick<ChainConfig, "chainId" | "vault" | "deployBlock">;
  wallet: string;
  noteKeyPrivateKey: string | string[];
  nowSeconds: number;
  scan: ClaimScan | null;
}): Promise<{ scan: ClaimScan; rows: ClaimRow[] }> {
  if (chain.deployBlock === undefined) throw new Error("This network has no deploy block, so its notes cannot be scanned.");
  const keys = Array.isArray(noteKeyPrivateKey) ? noteKeyPrivateKey : [noteKeyPrivateKey];
  const owner = `${wallet.toLowerCase()}|${keys.map((k) => new SigningKey(k).compressedPublicKey.toLowerCase()).join(",")}`;
  const prev = scan && scan.chainId === chain.chainId && scan.owner === owner ? scan : emptyClaimScan(chain.chainId, owner);
  const head = await reader.head();
  const fromBlock = prev.scannedTo === null ? chain.deployBlock : prev.scannedTo + 1;
  const ranges: BlockRange[] = [...prev.failedRanges, ...(fromBlock <= head ? [{ fromBlock, toBlock: head }] : [])];

  // The index is read once per refresh, from the first block this refresh scans. Without one, the chain is read.
  const index = ranges.length > 0 ? await reader.noteIndex(Math.min(...ranges.map((r) => r.fromBlock))) : null;
  const coverage = index?.coverage ?? null;

  const logs: Log[] = [];
  const indexed: IndexedNote[] = [];
  const failedRanges: BlockRange[] = [];
  for (const range of ranges) {
    if (index && coverage) {
      const out = await readWithIndex({ reader, vault: chain.vault, range, coverage, indexNotes: index.notes });
      if (out) {
        logs.push(...out.logs);
        indexed.push(...out.notes);
      } else {
        failedRanges.push(range);
      }
    } else {
      const out = await scanVaultLogs({ vault: chain.vault, getLogs: (filter) => reader.getLogs(filter), ...range });
      logs.push(...out.logs);
      failedRanges.push(...out.failedRanges);
    }
  }
  const decoded = decodeVaultLogs(logs);
  const fresh = await findIncomingNotes({
    wallet,
    noteKeyPrivateKey,
    events: uniqueByCommitment([...decoded.notes, ...indexed]),
    vault: reader,
  });

  const kept: IncomingNote[] = [];
  for (const known of prev.notes) {
    if (!(await reader.isCommitmentActive(known.note.dealId, known.commitment))) continue;
    if (await reader.isNullifierSpent(known.nullifier)) continue;
    kept.push(known);
  }
  const notes = [...kept, ...fresh.filter((n) => !kept.some((k) => k.commitment === n.commitment))];

  const reads = new Map<string, { deal: ClaimDeal; mandate: ClaimMandate }>();
  const rows: ClaimRow[] = [];
  for (const note of notes) {
    const dealId = note.note.dealId;
    let read = reads.get(dealId);
    if (!read) {
      read = { deal: await reader.getDeal(dealId), mandate: await reader.getMandate(dealId, wallet) };
      reads.set(dealId, read);
    }
    rows.push({ note, status: claimStatus({ note: note.note, wallet, deal: read.deal, mandate: read.mandate, nowSeconds }) });
  }

  return {
    scan: {
      chainId: chain.chainId,
      owner,
      // The head and the logs can come from different endpoints, and an endpoint one block behind returns no logs
      // for the newest block. The scan stops one block short so the next refresh reads the tip again.
      scannedTo: Math.max(prev.scannedTo ?? -1, head - 1),
      failedRanges,
      funded: uniqueEvents([...prev.funded, ...decoded.funded]),
      grants: uniqueEvents([...prev.grants, ...decoded.grants]),
      notes,
    },
    rows,
  };
}

/**
 * The blocks in `range` that `coverage` does not reach. A coverage that misses the range leaves all of it.
 */
export function uncoveredBy(range: BlockRange, coverage: IndexCoverage | null): BlockRange[] {
  if (!coverage || coverage.through < range.fromBlock || coverage.from > range.toBlock) return [range];
  const gaps: BlockRange[] = [];
  if (coverage.from > range.fromBlock) gaps.push({ fromBlock: range.fromBlock, toBlock: coverage.from - 1 });
  if (coverage.through < range.toBlock) gaps.push({ fromBlock: coverage.through + 1, toBlock: range.toBlock });
  return gaps;
}

/**
 * Reads one range when the index covers part of it. Deal and grant events come from the chain for the whole range.
 * Note events come from the index inside its coverage and from the chain outside it. A failed read anywhere in the
 * range returns null, so the next refresh reads the whole range again and adds each event once.
 */
async function readWithIndex({
  reader,
  vault,
  range,
  coverage,
  indexNotes,
}: {
  reader: ClaimReader;
  vault: string;
  range: BlockRange;
  coverage: IndexCoverage;
  indexNotes: IndexedNote[];
}): Promise<{ logs: Log[]; notes: IndexedNote[] } | null> {
  const getLogs = (filter: LogFilter) => reader.getLogs(filter);
  const deals = await scanVaultLogs({ vault, getLogs, eventTopics: [TOPIC.DealFunded, TOPIC.MandateGranted], ...range });
  const logs = [...deals.logs];
  let failed = deals.failedRanges.length > 0;
  for (const gap of uncoveredBy(range, coverage)) {
    const out = await scanVaultLogs({ vault, getLogs, eventTopics: [TOPIC.EncryptedNoteCreated], ...gap });
    logs.push(...out.logs);
    failed ||= out.failedRanges.length > 0;
  }
  if (failed) return null;
  const notes = indexNotes.filter(
    (n) =>
      n.blockNumber >= range.fromBlock &&
      n.blockNumber <= range.toBlock &&
      n.blockNumber >= coverage.from &&
      n.blockNumber <= coverage.through
  );
  return { logs, notes };
}

/** Drops repeats of an event, which the one-block overlap at the tip can read twice. */
function uniqueEvents<T extends { txHash: string }>(events: T[]): T[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Keeps the first event for each commitment, so a note that the index and the chain both hold counts once. */
function uniqueByCommitment<T extends { commitment: string }>(events: T[]): T[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = event.commitment.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The chain reads a claim scan makes on QIE, through the read endpoints with retry. */
export function vaultClaimReader(chain: Pick<ChainConfig, "chainId" | "vault" | "noteKeyRegistry">): ClaimReader {
  if (chain.chainId !== 1983 && chain.chainId !== 1990) throw new Error("Notes can only be read on QIE Testnet or QIE Mainnet.");
  const network: ReadNetwork = chain.chainId === 1990 ? "mainnet" : "testnet";
  const onVault = <T>(run: (vault: Contract) => Promise<T>) =>
    withReadRetry(network, (provider) => run(new Contract(chain.vault, VAULT_READ_ABI, provider)));
  return {
    head: () => withReadRetry(network, (provider) => provider.getBlockNumber()),
    // A log read over a wide range is slow on some endpoints and fast on others, so every endpoint is asked at once
    // and the first answer is kept. Reading them one after another made a mainnet scan take minutes.
    getLogs: (filter) => withReadRace(network, (provider) => provider.getLogs(filter)),
    isCommitmentActive: (dealId, commitment) => onVault((vault) => vault.isCommitmentActive(dealId, commitment)),
    isNullifierSpent: (nullifier) => onVault((vault) => vault.isNullifierSpent(nullifier)),
    getDeal: (dealId) =>
      onVault(async (vault) => {
        const deal = await vault.getDeal(dealId);
        return {
          originator: deal.originator,
          remainingBalance: BigInt(deal.remainingBalance),
          expiresAt: Number(deal.expiresAt),
          cancelled: Boolean(deal.cancelled),
        };
      }),
    getMandate: (dealId, actor) =>
      onVault(async (vault) => {
        const mandate = await vault.getMandate(dealId, actor);
        return {
          legMask: BigInt(mandate.legMask),
          maxAmount: BigInt(mandate.maxAmount),
          spentAmount: BigInt(mandate.spentAmount),
          expiresAt: BigInt(mandate.expiresAt),
          revoked: Boolean(mandate.revoked),
        };
      }),
    publishedKeyCheck: (wallet, derivedPublicKey) => {
      const registry = chain.noteKeyRegistry;
      if (!registry) throw new Error("This network has no note key registry yet.");
      return withReadRetry(network, (provider) => checkPublishedKey({ provider, registry, wallet, derivedPublicKey }));
    },
    noteIndex: async (fromBlock) => {
      const baseUrl = noteIndexBaseUrl(chain.chainId);
      if (!baseUrl) return null;
      try {
        return await fetchNoteIndex({ baseUrl, fromBlock });
      } catch {
        // The chain is the authority. A failed index read makes the scan slower, and never wrong.
        return null;
      }
    },
  };
}
