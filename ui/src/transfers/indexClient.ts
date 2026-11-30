import { getRuntimeConfig } from "../runtimeConfig";
import type { IncomingEvent } from "./incoming";

/** Notes per page. The API refuses a larger limit, so a page never holds more. */
export const NOTE_INDEX_PAGE_LIMIT = 500;

/** How long one index request may take before the caller falls back to the chain. */
const REQUEST_TIMEOUT_MS = 15_000;

/** A note the index holds: the vault's event, as the chain emitted it. */
export type IndexedNote = IncomingEvent;

/** The blocks the index is complete for, inclusive. */
export interface IndexCoverage {
  from: number;
  through: number;
}

export interface NoteIndex {
  /** Null when the index has no coverage yet. The caller then reads every block from the chain. */
  coverage: IndexCoverage | null;
  notes: IndexedNote[];
}

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

interface IndexPage {
  notes: IndexedNote[];
  indexedFrom: number | null;
  indexedThrough: number;
  hasMore: boolean;
}

const HEX_32 = /^0x[0-9a-fA-F]{64}$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;

const isHex32 = (v: unknown): v is string => typeof v === "string" && HEX_32.test(v);
const isHexBytes = (v: unknown): v is string => typeof v === "string" && HEX_BYTES.test(v);
const isWholeNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function parseNote(raw: unknown): IndexedNote {
  const n = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (
    !isHex32(n.dealId) ||
    !isWholeNumber(n.legIndex) ||
    !isHex32(n.commitment) ||
    !isHexBytes(n.encryptedNote) ||
    !isWholeNumber(n.blockNumber) ||
    !isHex32(n.txHash)
  ) {
    throw new Error("The note index held an unexpected note.");
  }
  return {
    dealId: n.dealId,
    legIndex: n.legIndex,
    commitment: n.commitment,
    encryptedNote: n.encryptedNote,
    blockNumber: n.blockNumber,
    txHash: n.txHash,
  };
}

function parsePage(body: unknown): IndexPage {
  const p = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const indexedFromOk = p.indexedFrom === null || isWholeNumber(p.indexedFrom);
  if (!Array.isArray(p.notes) || !indexedFromOk || !isWholeNumber(p.indexedThrough) || typeof p.hasMore !== "boolean") {
    throw new Error("The note index reply was unexpected.");
  }
  return {
    notes: p.notes.map(parseNote),
    indexedFrom: p.indexedFrom as number | null,
    indexedThrough: p.indexedThrough,
    hasMore: p.hasMore,
  };
}

async function fetchPage(root: string, fromBlock: number, fetchFn: FetchFn): Promise<IndexPage> {
  const url = `${root}/v1/chain/encrypted-notes?fromBlock=${fromBlock}&limit=${NOTE_INDEX_PAGE_LIMIT}`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`The note index answered with HTTP ${res.status}.`);
  return parsePage(await res.json());
}

function coverageOf(page: IndexPage): IndexCoverage | null {
  if (page.indexedFrom === null || page.indexedThrough < page.indexedFrom) return null;
  return { from: page.indexedFrom, through: page.indexedThrough };
}

/**
 * Reads the note index from `fromBlock` on, one page at a time, and keeps one copy of each note. Coverage comes
 * from the first page. The API reads its checkpoint before the notes, so every note up to that checkpoint is in
 * the pages that follow. Throws on a failed request, a malformed reply, or a page that adds no new note, so the
 * caller reads the chain instead.
 */
export async function fetchNoteIndex({
  baseUrl,
  fromBlock,
  fetchFn = (url, init) => fetch(url, init),
}: {
  baseUrl: string;
  fromBlock: number;
  fetchFn?: FetchFn;
}): Promise<NoteIndex> {
  const root = baseUrl.replace(/\/+$/, "");
  const byCommitment = new Map<string, IndexedNote>();
  let coverage: IndexCoverage | null | undefined;
  let from = fromBlock;
  for (;;) {
    const page = await fetchPage(root, from, fetchFn);
    if (coverage === undefined) coverage = coverageOf(page);
    const before = byCommitment.size;
    for (const note of page.notes) {
      const key = note.commitment.toLowerCase();
      if (!byCommitment.has(key)) byCommitment.set(key, note);
    }
    if (!page.hasMore) break;
    if (byCommitment.size === before) {
      throw new Error("The note index added no new notes on a page, so it cannot move on.");
    }
    from = page.notes[page.notes.length - 1].blockNumber;
  }
  return { coverage: coverage ?? null, notes: [...byCommitment.values()] };
}

/**
 * The API that serves the note index for a chain. Each network has its own API, and a chain never reads another
 * network's index, because that index could hide notes. Null when the network has no API.
 */
export function noteIndexBaseUrl(chainId: number): string | null {
  const config = getRuntimeConfig();
  if (chainId === 1990) return config.mainnetApiUrl || null;
  if (chainId === 1983) {
    return config.apiUrl || (import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8080";
  }
  return null;
}
