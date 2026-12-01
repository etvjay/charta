// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Wallet, getAddress, keccak256 } from "ethers";
import { deriveKeyring, deriveNoteKey, deriveNoteKeyV2, noteKeyMessage, noteKeyMessageV2, ringPrivateKeys } from "./noteKey";
import { creatorNoteSecrets, creatorDealsWithoutSecrets, recoverCreatorNotes } from "./recovery";
import { findIncomingNotes } from "./incoming";
import { encryptNote, noteCommitment, noteNullifier, type Note } from "./notes";

const wallet = new Wallet("0x" + "21".repeat(32));
const CREATOR = wallet.address;
const DEAL = "0x" + "12".repeat(32);

describe("v2 note key", () => {
  it("uses its own message, so a v1 signature cannot produce a v2 key", () => {
    expect(noteKeyMessageV2(CREATOR)).not.toBe(noteKeyMessage(CREATOR));
    expect(noteKeyMessageV2(CREATOR)).toContain("Charta note key v2");
    expect(noteKeyMessageV2(CREATOR)).toContain(CREATOR.toLowerCase());
  });

  it("derives a different key from v1 for the same wallet, and the same key every time", async () => {
    const v1 = await deriveNoteKey(wallet);
    const v2 = await deriveNoteKeyV2(wallet);
    const again = await deriveNoteKeyV2(wallet);
    expect(v2.privateKey).not.toBe(v1.privateKey);
    expect(v2).toEqual(again);
  });

  it("separates the domain, so v2 is not a plain hash of the signature", async () => {
    const sig = await wallet.signMessage(noteKeyMessageV2(CREATOR));
    expect((await deriveNoteKeyV2(wallet)).privateKey).not.toBe(keccak256(sig));
  });
});

describe("keyring", () => {
  it("holds v2 as current and v1 as the only legacy key", async () => {
    const ring = await deriveKeyring(wallet);
    expect(ring.current).toEqual(await deriveNoteKeyV2(wallet));
    expect(ring.legacy).toEqual([await deriveNoteKey(wallet)]);
    expect(ringPrivateKeys(ring)).toEqual([ring.current.privateKey, ring.legacy[0].privateKey]);
  });

  it("lists only the current key when there is no legacy key", () => {
    const k = { privateKey: "0x" + "33".repeat(32), publicKey: "0x02" + "00".repeat(32) };
    expect(ringPrivateKeys({ current: k, legacy: [] })).toEqual([k.privateKey]);
  });
});

function firstNote(key: string, dealId: string, amount: string): { note: Note; commitment: string } {
  const note: Note = { dealId, legIndex: 0, stealthAddress: getAddress(CREATOR), amountBaseUnits: amount, ...creatorNoteSecrets(key, dealId) };
  return { note, commitment: noteCommitment(note) };
}

describe("recovery with a keyring", () => {
  it("rebuilds a note made with the legacy key when the current key is listed first", async () => {
    const ring = await deriveKeyring(wallet);
    const old = firstNote(ring.legacy[0].privateKey, DEAL, "5000000");
    const vault = { isCommitmentActive: async () => true };
    const funded = [{ dealId: DEAL, originator: CREATOR, dealRoot: old.commitment, totalFunded: "5000000", legCount: 1 }];
    expect(await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: ringPrivateKeys(ring), funded, vault })).toEqual([old.note]);
    expect(await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: ring.current.privateKey, funded, vault })).toEqual([]);
  });

  it("does not report a deal as lost when any key in the ring rebuilds it", async () => {
    const ring = await deriveKeyring(wallet);
    const old = firstNote(ring.legacy[0].privateKey, DEAL, "5000000");
    const funded = [{ dealId: DEAL, originator: CREATOR, dealRoot: old.commitment, totalFunded: "5000000", legCount: 1 }];
    expect(creatorDealsWithoutSecrets({ creator: CREATOR, noteKeyPrivateKey: ringPrivateKeys(ring), funded })).toEqual([]);
    expect(creatorDealsWithoutSecrets({ creator: CREATOR, noteKeyPrivateKey: ring.current.privateKey, funded })).toEqual([DEAL]);
  });
});

describe("incoming notes with a keyring", () => {
  it("opens a note sent to the legacy key", async () => {
    const ring = await deriveKeyring(wallet);
    const note: Note = { dealId: DEAL, legIndex: 1, stealthAddress: getAddress(CREATOR), amountBaseUnits: "7", salt: "5", secret: "9" };
    const commitment = noteCommitment(note);
    const event = { dealId: DEAL, legIndex: 1, commitment, encryptedNote: await encryptNote(ring.legacy[0].publicKey, note), blockNumber: 1, txHash: "0x" + "ab".repeat(32) };
    const vault = { isCommitmentActive: async () => true, isNullifierSpent: async () => false };
    const found = await findIncomingNotes({ wallet: CREATOR, noteKeyPrivateKey: ringPrivateKeys(ring), events: [event as never], vault });
    expect(found.map((f) => f.commitment)).toEqual([commitment]);
    expect(found[0].nullifier).toBe(noteNullifier(commitment, "9"));
    expect(await findIncomingNotes({ wallet: CREATOR, noteKeyPrivateKey: ring.current.privateKey, events: [event as never], vault })).toEqual([]);
  });
});
