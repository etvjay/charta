import { describe, expect, it, vi } from "vitest";
import { getAddress } from "ethers";
import { noteCommitment, type Note } from "./notes";
import { creatorDealsWithoutSecrets, creatorNoteSecrets, recoverCreatorNotes } from "./recovery";

const KEY = "0x" + "11".repeat(32);
const OTHER_KEY = "0x" + "21".repeat(32);
const DEAL = "0x" + "12".repeat(32);
const OTHER_DEAL = "0x" + "13".repeat(32);
const CREATOR = "0xabc0000000000000000000000000000000000001";
const STRANGER = "0xdef0000000000000000000000000000000000002";

/** The first note a deal holds when the creator makes it with `key`, and the commitment the vault stores for it. */
function firstNote(key: string, dealId: string, amount: string): { note: Note; commitment: string } {
  const note: Note = { dealId, legIndex: 0, stealthAddress: getAddress(CREATOR), amountBaseUnits: amount, ...creatorNoteSecrets(key, dealId) };
  return { note, commitment: noteCommitment(note) };
}

function funded(dealId: string, dealRoot: string, totalFunded: string, originator = CREATOR) {
  return { dealId, originator, dealRoot, totalFunded, legCount: 1 };
}

describe("creatorNoteSecrets", () => {
  it("gives the same salt and secret every time for one key and deal", () => {
    expect(creatorNoteSecrets(KEY, DEAL)).toEqual(creatorNoteSecrets(KEY, DEAL));
  });

  it("gives a different salt and secret for each deal and for each key", () => {
    const base = creatorNoteSecrets(KEY, DEAL);
    for (const other of [creatorNoteSecrets(KEY, OTHER_DEAL), creatorNoteSecrets(OTHER_KEY, DEAL)]) {
      expect(other.salt).not.toBe(base.salt);
      expect(other.secret).not.toBe(base.secret);
    }
  });

  it("keeps the salt and the secret inside the field", () => {
    for (const deal of [DEAL, OTHER_DEAL]) {
      const { salt, secret } = creatorNoteSecrets(KEY, deal);
      expect(BigInt(salt)).toBeLessThan(2n ** 248n);
      expect(BigInt(secret)).toBeLessThan(2n ** 248n);
    }
  });

  it("matches the pinned vector for key 0x11 repeated and deal 0x12 repeated", () => {
    expect(creatorNoteSecrets(KEY, DEAL)).toEqual({
      salt: "257711679679404045846515082939895220341349933340418781737862325084446317884",
      secret: "8339601928079905114341379814715031385186721548018313613978486695518840329",
    });
  });
});

describe("recoverCreatorNotes", () => {
  it("returns the first note when its commitment matches the deal root and is still active", async () => {
    const { note, commitment } = firstNote(KEY, DEAL, "42000000");
    const vault = { isCommitmentActive: vi.fn(async () => true) };
    const out = await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [funded(DEAL, commitment, "42000000")], vault });
    expect(out).toEqual([note]);
    expect(vault.isCommitmentActive).toHaveBeenCalledWith(DEAL, commitment);
  });

  it("makes no vault read for a note the scan already checked as active", async () => {
    const { note, commitment } = firstNote(KEY, DEAL, "42000000");
    const vault = { isCommitmentActive: vi.fn(async () => true) };
    const out = await recoverCreatorNotes({
      creator: CREATOR,
      noteKeyPrivateKey: KEY,
      funded: [funded(DEAL, commitment, "42000000")],
      vault,
      alreadyActive: [commitment.toUpperCase().replace("0X", "0x")],
    });
    expect(out).toEqual([note]);
    expect(vault.isCommitmentActive).not.toHaveBeenCalled();
  });

  it("skips a deal made before the change without asking the vault", async () => {
    const vault = { isCommitmentActive: vi.fn(async () => true) };
    const out = await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [funded(DEAL, "0x" + "ee".repeat(32), "42000000")], vault });
    expect(out).toEqual([]);
    expect(vault.isCommitmentActive).not.toHaveBeenCalled();
  });

  it("skips a note the vault no longer lists as active", async () => {
    const { commitment } = firstNote(KEY, DEAL, "42000000");
    const out = await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [funded(DEAL, commitment, "42000000")], vault: { isCommitmentActive: async () => false } });
    expect(out).toEqual([]);
  });

  it("skips deals another wallet funded", async () => {
    const { commitment } = firstNote(KEY, DEAL, "42000000");
    const out = await recoverCreatorNotes({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [funded(DEAL, commitment, "42000000", STRANGER)], vault: { isCommitmentActive: async () => true } });
    expect(out).toEqual([]);
  });
});

describe("creatorDealsWithoutSecrets", () => {
  it("lists only this creator's deals that the key cannot derive", () => {
    const { commitment } = firstNote(KEY, DEAL, "42000000");
    const mine = funded(DEAL, commitment, "42000000");
    const old = funded(OTHER_DEAL, "0x" + "ee".repeat(32), "9000000");
    const theirs = funded("0x" + "14".repeat(32), "0x" + "ef".repeat(32), "1", STRANGER);
    expect(creatorDealsWithoutSecrets({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [mine, old, theirs] })).toEqual([OTHER_DEAL]);
  });

  it("ignores deals with more than one leg, which the Transfers page never makes", () => {
    const hosted = { ...funded(OTHER_DEAL, "0x" + "ee".repeat(32), "9000000"), legCount: 2 };
    expect(creatorDealsWithoutSecrets({ creator: CREATOR, noteKeyPrivateKey: KEY, funded: [hosted] })).toEqual([]);
  });
});
