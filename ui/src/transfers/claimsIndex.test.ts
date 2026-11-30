// @vitest-environment node
import { describe, expect, it } from "vitest";
import { refreshClaims, uncoveredBy, type ClaimScan } from "./claims";
import { encryptNote, noteCommitment, type NotePayload } from "./notes";
import { TOPIC } from "./vaultRead";
import type { NoteIndex } from "./indexClient";
import { DEAL_ID, NOTE_PK, NOTE_PUB, NOW, VAULT, WALLET, fakeClaimReader, noteLog, payloadFor } from "../test/claimFixtures";

const chain = { chainId: 1983, vault: VAULT, deployBlock: 1000 };
const refresh = (reader: Parameters<typeof refreshClaims>[0]["reader"], scan: ClaimScan | null = null) =>
  refreshClaims({ reader, chain, wallet: WALLET, noteKeyPrivateKey: NOTE_PK, nowSeconds: NOW, scan });

/** An index entry for a note, with the fields the API returns for a vault event. */
async function indexEntry(note: NotePayload, blockNumber: number) {
  return {
    dealId: DEAL_ID,
    legIndex: note.legIndex,
    commitment: noteCommitment(note),
    encryptedNote: await encryptNote(NOTE_PUB, note),
    blockNumber,
    txHash: "0x" + blockNumber.toString(16).padStart(64, "0"),
  };
}

const NOTE_TOPICS = JSON.stringify([[TOPIC.EncryptedNoteCreated]]);
const CHAIN_TOPICS = JSON.stringify([[TOPIC.DealFunded, TOPIC.MandateGranted]]);
const ALL_TOPICS = JSON.stringify([[TOPIC.DealFunded, TOPIC.MandateGranted, TOPIC.EncryptedNoteCreated]]);

describe("uncoveredBy", () => {
  it("returns the parts of a range that the coverage does not reach", () => {
    expect(uncoveredBy({ fromBlock: 0, toBlock: 100 }, { from: 10, through: 50 })).toEqual([
      { fromBlock: 0, toBlock: 9 },
      { fromBlock: 51, toBlock: 100 },
    ]);
    expect(uncoveredBy({ fromBlock: 20, toBlock: 30 }, { from: 10, through: 50 })).toEqual([]);
    expect(uncoveredBy({ fromBlock: 1000, toBlock: 25_000 }, { from: 1000, through: 20_000 })).toEqual([{ fromBlock: 20_001, toBlock: 25_000 }]);
  });
});

describe("refreshClaims with the note index", () => {
  it("takes notes from the index for the blocks it covers and reads the rest from the chain", async () => {
    const early = payloadFor({ salt: "301" });
    const late = payloadFor({ salt: "302" });
    const index: NoteIndex = { coverage: { from: 1000, through: 20_000 }, notes: [await indexEntry(early, 5000)] };
    const fake = fakeClaimReader({
      head: 25_000,
      logs: [await noteLog(late, 22_000)],
      failFrom: new Set(),
      active: new Set([noteCommitment(early), noteCommitment(late)]),
      spent: new Set(),
      revoked: false,
      index,
    });
    const out = await refresh(fake.reader);
    expect(out.rows.map((row) => row.note.commitment).sort()).toEqual([noteCommitment(early), noteCommitment(late)].sort());
    const noteScans = fake.getLogs.mock.calls.filter(([f]) => JSON.stringify(f.topics) === NOTE_TOPICS);
    expect(noteScans.map(([f]) => [f.fromBlock, f.toBlock])).toEqual([[20_001, 25_000]]);
    const chainScans = fake.getLogs.mock.calls.filter(([f]) => JSON.stringify(f.topics) === CHAIN_TOPICS);
    expect(chainScans.map(([f]) => [f.fromBlock, f.toBlock])).toEqual([
      [1000, 10_999],
      [11_000, 20_999],
      [21_000, 25_000],
    ]);
  });

  it("reads every block from the chain, with all three topics, when the index holds no coverage", async () => {
    const note = payloadFor({ salt: "303" });
    const fake = fakeClaimReader({
      head: 25_000,
      logs: [await noteLog(note, 5000)],
      failFrom: new Set(),
      active: new Set([noteCommitment(note)]),
      spent: new Set(),
      revoked: false,
      index: { coverage: null, notes: [] },
    });
    const out = await refresh(fake.reader);
    expect(out.rows).toHaveLength(1);
    expect(fake.getLogs.mock.calls.map(([f]) => [f.fromBlock, f.toBlock])).toEqual([
      [1000, 10_999],
      [11_000, 20_999],
      [21_000, 25_000],
    ]);
    expect(fake.getLogs.mock.calls.every(([f]) => JSON.stringify(f.topics) === ALL_TOPICS)).toBe(true);
  });

  it("shows a note once when the index and the chain both have it", async () => {
    const note = payloadFor({ salt: "304" });
    const fake = fakeClaimReader({
      head: 25_000,
      logs: [await noteLog(note, 22_000)],
      failFrom: new Set(),
      active: new Set([noteCommitment(note)]),
      spent: new Set(),
      revoked: false,
      // Block 22000 is past the index coverage, so the index copy is ignored and the chain copy is used.
      index: { coverage: { from: 1000, through: 20_000 }, notes: [await indexEntry(note, 22_000)] },
    });
    const out = await refresh(fake.reader);
    expect(out.rows.map((row) => row.note.commitment)).toEqual([noteCommitment(note)]);
  });
});
