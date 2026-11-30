// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SigningKey, Wallet } from "ethers";
import { findIncomingNotes, type IncomingEvent, type NoteStatusReader } from "./incoming";
import { encryptNote, noteCommitment, noteNullifier, type NotePayload } from "./notes";

// Test keys only. None of these hold funds.
const NOTE_PK = "0x" + "71".repeat(32);
const OTHER_NOTE_PK = "0x" + "72".repeat(32);
const NOTE_PUB = new SigningKey(NOTE_PK).compressedPublicKey;
const OTHER_PUB = new SigningKey(OTHER_NOTE_PK).compressedPublicKey;
const WALLET = new Wallet("0x" + "61".repeat(32)).address;
const OTHER_WALLET = new Wallet("0x" + "62".repeat(32)).address;
const DEAL_ID = "0x" + "12".repeat(31);
const OTHER_DEAL_ID = "0x" + "13".repeat(31);
const TX_HASH = "0x" + "aa".repeat(32);

const payload: NotePayload = {
  dealId: DEAL_ID,
  legIndex: 1,
  stealthAddress: WALLET,
  amountBaseUnits: "6000000",
  salt: "111",
  secret: "222",
};

/** A vault that reports the given commitments as active and the given nullifiers as spent. */
function vaultWith(active: string[], spent: string[] = []): NoteStatusReader {
  return {
    isCommitmentActive: async (_dealId, commitment) => active.includes(commitment),
    isNullifierSpent: async (nullifier) => spent.includes(nullifier),
  };
}

/** The event the vault emits for a note. The envelope is encrypted to the note key, and the commitment is the note's. */
async function eventFor(note: NotePayload, publicKey = NOTE_PUB, overrides: Partial<IncomingEvent> = {}): Promise<IncomingEvent> {
  return {
    dealId: note.dealId,
    legIndex: note.legIndex,
    commitment: noteCommitment(note),
    encryptedNote: await encryptNote(publicKey, note),
    blockNumber: 10_000,
    txHash: TX_HASH,
    ...overrides,
  };
}

describe("findIncomingNotes", () => {
  it("returns a note this key reads, addressed to this wallet, that is active and unspent", async () => {
    const event = await eventFor(payload);
    const commitment = noteCommitment(payload);
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([commitment]),
    });
    expect(found).toEqual([
      { note: payload, commitment, nullifier: noteNullifier(commitment, "222"), blockNumber: 10_000, txHash: TX_HASH },
    ]);
  });

  it("matches the wallet without regard to address case", async () => {
    const lower = { ...payload, stealthAddress: WALLET.toLowerCase() };
    const event = await eventFor(lower);
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment]),
    });
    expect(found).toHaveLength(1);
  });

  it("skips an envelope this key cannot open, without an error", async () => {
    const otherKey = await eventFor(payload, OTHER_PUB);
    const junk = { ...(await eventFor(payload)), encryptedNote: "0x1234" };
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [otherKey, junk],
      vault: vaultWith([otherKey.commitment]),
    });
    expect(found).toEqual([]);
  });

  it("skips a note whose commitment does not match the event", async () => {
    const event = await eventFor(payload, NOTE_PUB, { commitment: "0x" + "99".repeat(32) });
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment]),
    });
    expect(found).toEqual([]);
  });

  it("skips a note whose commitment is not active on chain", async () => {
    const event = await eventFor(payload);
    const found = await findIncomingNotes({ wallet: WALLET, noteKeyPrivateKey: NOTE_PK, events: [event], vault: vaultWith([]) });
    expect(found).toEqual([]);
  });

  it("skips a note whose nullifier is already spent", async () => {
    const event = await eventFor(payload);
    const spent = noteNullifier(event.commitment, "222");
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment], [spent]),
    });
    expect(found).toEqual([]);
  });

  it("skips a note addressed to another wallet", async () => {
    const other = { ...payload, stealthAddress: OTHER_WALLET };
    const event = await eventFor(other);
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment]),
    });
    expect(found).toEqual([]);
  });

  it("skips a note whose deal differs from the event's deal", async () => {
    const event = await eventFor(payload, NOTE_PUB, { dealId: OTHER_DEAL_ID });
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment]),
    });
    expect(found).toEqual([]);
  });

  it("skips a note that carries no spend secret", async () => {
    const event = await eventFor({ ...payload, secret: "" });
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [event],
      vault: vaultWith([event.commitment]),
    });
    expect(found).toEqual([]);
  });

  it("returns the notes in event order", async () => {
    const first = await eventFor({ ...payload, salt: "111" }, NOTE_PUB, { blockNumber: 10_001 });
    const second = await eventFor({ ...payload, salt: "333" }, NOTE_PUB, { blockNumber: 10_002 });
    const found = await findIncomingNotes({
      wallet: WALLET,
      noteKeyPrivateKey: NOTE_PK,
      events: [first, second],
      vault: vaultWith([first.commitment, second.commitment]),
    });
    expect(found.map((n) => n.blockNumber)).toEqual([10_001, 10_002]);
  });
});
