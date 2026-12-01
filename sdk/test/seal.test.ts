import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { sealLegTerms, openSealedTerms, type SealedTerms } from "../src/index.js";

const dealId = "DEAL-SEAL-1";
const originator = Wallet.createRandom();
const actor = Wallet.createRandom();
const observer = Wallet.createRandom();
const approver = Wallet.createRandom();
const outsider = Wallet.createRandom();

const keyOf = (w: Wallet) => w.signingKey.compressedPublicKey;
const noteKeys = Object.fromEntries(
  [originator, actor, observer, approver].map((w) => [w.address.toLowerCase(), keyOf(w)])
);

const terms = {
  netPayout: "10000.00 QUSDC",
  unitPrice: "100.00 QUSDC",
  internalMargin: "18.5%",
};

function seal(overrides: Record<string, unknown> = {}) {
  return sealLegTerms({
    dealId,
    legIndex: 0,
    originator: originator.address,
    actor: actor.address,
    observers: [observer.address],
    approvers: [approver.address],
    title: "Primary Component Supply",
    terms,
    redactedFieldsForActor: ["internalMargin"],
    redactedFieldsForObserver: ["unitPrice", "internalMargin"],
    noteKeys,
    ...overrides,
  });
}

const open = (s: SealedTerms, w: Wallet, ctx: Partial<{ dealId: string; legIndex: number }> = {}) =>
  openSealedTerms(s, {
    dealId: ctx.dealId ?? dealId,
    legIndex: ctx.legIndex ?? 0,
    address: w.address,
    noteKeyPrivateKey: w.privateKey,
  });

describe("sealed terms", () => {
  it("round trips for the originator", async () => {
    const s = await seal();
    expect(s.v).toBe(1);
    const out = await open(s, originator);
    expect(out).toEqual({ title: "Primary Component Supply", terms });
  });

  it("each role opens only its groups", async () => {
    const s = await seal();
    expect(await open(s, actor)).toEqual({
      title: "Primary Component Supply",
      terms: { netPayout: terms.netPayout, unitPrice: terms.unitPrice },
    });
    for (const w of [observer, approver]) {
      expect(await open(s, w)).toEqual({
        title: "Primary Component Supply",
        terms: { netPayout: terms.netPayout },
      });
    }
    expect(await open(s, outsider)).toEqual({ terms: {} });
  });

  it("does not put plaintext in the sealed output", async () => {
    const json = JSON.stringify(await seal());
    for (const v of ["Primary Component", "QUSDC", "18.5", "internalMargin"]) {
      expect(json).not.toContain(v);
    }
  });

  it("fails with the wrong key", async () => {
    const s = await seal();
    await expect(
      openSealedTerms(s, { dealId, legIndex: 0, address: actor.address, noteKeyPrivateKey: outsider.privateKey })
    ).rejects.toThrow();
  });

  it("fails when ciphertext is tampered", async () => {
    const s = await seal();
    const g = s.groups.find((x) => x.wraps.some((w) => w.to === originator.address.toLowerCase()))!;
    const last = g.ct.slice(-1) === "0" ? "1" : "0";
    g.ct = g.ct.slice(0, -1) + last;
    await expect(open(s, originator)).rejects.toThrow();
  });

  it("fails when moved to another legIndex or dealId", async () => {
    const s = await seal();
    await expect(open(s, originator, { legIndex: 1 })).rejects.toThrow();
    await expect(open(s, originator, { dealId: "OTHER" })).rejects.toThrow();
  });

  it("fails when a group id is swapped", async () => {
    const s = await seal();
    s.groups[0].id = "g9";
    await expect(open(s, originator)).rejects.toThrow();
  });

  it("names the address missing from noteKeys", async () => {
    const partial = { ...noteKeys };
    delete partial[observer.address.toLowerCase()];
    await expect(seal({ noteKeys: partial })).rejects.toThrow(observer.address.toLowerCase());
  });

  it("uses a single group when nothing is redacted", async () => {
    const s = await seal({ redactedFieldsForActor: [], redactedFieldsForObserver: [] });
    expect(s.groups).toHaveLength(1);
    expect(s.groups[0].wraps).toHaveLength(4);
  });
});
