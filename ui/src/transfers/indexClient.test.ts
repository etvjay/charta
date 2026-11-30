// @vitest-environment node
import { describe, expect, it } from "vitest";
import { NOTE_INDEX_PAGE_LIMIT, fetchNoteIndex } from "./indexClient";

const DEAL = "0x" + "ab".repeat(32);
const hex = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const entry = (block: number, n: number) => ({
  dealId: DEAL,
  legIndex: 0,
  commitment: hex(0x1000 + n),
  encryptedNote: "0x0102",
  blockNumber: block,
  txHash: hex(0x2000 + n),
});

/** A fetch stand-in that answers with the given JSON bodies, in order. */
function replies(...bodies: unknown[]) {
  const queue = [...bodies];
  return async (_input: string, _init?: RequestInit) =>
    new Response(JSON.stringify(queue.shift()), { status: 200, headers: { "content-type": "application/json" } });
}

const BASE = "https://api.example";

describe("fetchNoteIndex", () => {
  it("reads every page, keeps one copy of a note seen twice, and reports the coverage", async () => {
    const urls: string[] = [];
    const fetchFn = async (input: string, init?: RequestInit) => {
      urls.push(input);
      const body = urls.length === 1
        ? { notes: [entry(10, 1), entry(20, 2)], indexedFrom: 5, indexedThrough: 40, hasMore: true }
        : { notes: [entry(20, 2), entry(30, 3)], indexedFrom: 5, indexedThrough: 40, hasMore: false };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const out = await fetchNoteIndex({ baseUrl: BASE + "/", fromBlock: 0, fetchFn });
    expect(out.coverage).toEqual({ from: 5, through: 40 });
    expect(out.notes.map((n) => n.blockNumber)).toEqual([10, 20, 30]);
    expect(urls).toEqual([
      `${BASE}/v1/chain/encrypted-notes?fromBlock=0&limit=${NOTE_INDEX_PAGE_LIMIT}`,
      `${BASE}/v1/chain/encrypted-notes?fromBlock=20&limit=${NOTE_INDEX_PAGE_LIMIT}`,
    ]);
  });

  it("reports no coverage when the index has no start yet", async () => {
    const out = await fetchNoteIndex({
      baseUrl: BASE,
      fromBlock: 0,
      fetchFn: replies({ notes: [], indexedFrom: null, indexedThrough: 0, hasMore: false }),
    });
    expect(out).toEqual({ coverage: null, notes: [] });
  });

  it("reports no coverage when the bounds are empty", async () => {
    const out = await fetchNoteIndex({
      baseUrl: BASE,
      fromBlock: 0,
      fetchFn: replies({ notes: [], indexedFrom: 50, indexedThrough: 40, hasMore: false }),
    });
    expect(out.coverage).toBeNull();
  });

  it("throws on an HTTP error", async () => {
    const fetchFn = async () => new Response("unavailable", { status: 503 });
    await expect(fetchNoteIndex({ baseUrl: BASE, fromBlock: 0, fetchFn })).rejects.toThrow(/503/);
  });

  it("throws on a reply of the wrong shape", async () => {
    const fetchFn = replies({ notes: "not a list", indexedFrom: null, indexedThrough: 0, hasMore: false });
    await expect(fetchNoteIndex({ baseUrl: BASE, fromBlock: 0, fetchFn })).rejects.toThrow(/unexpected/);
  });

  it("throws on a note whose hash field is not hex", async () => {
    const bad = { ...entry(10, 1), commitment: "not-hex" };
    const fetchFn = replies({ notes: [bad], indexedFrom: 5, indexedThrough: 40, hasMore: false });
    await expect(fetchNoteIndex({ baseUrl: BASE, fromBlock: 0, fetchFn })).rejects.toThrow(/unexpected note/);
  });

  it("throws when a page adds no new note, so the caller reads the chain instead", async () => {
    const fetchFn = replies(
      { notes: [entry(10, 1)], indexedFrom: 5, indexedThrough: 40, hasMore: true },
      { notes: [entry(10, 1)], indexedFrom: 5, indexedThrough: 40, hasMore: true }
    );
    await expect(fetchNoteIndex({ baseUrl: BASE, fromBlock: 0, fetchFn })).rejects.toThrow(/no new notes/);
  });
});
