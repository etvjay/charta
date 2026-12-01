import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { SigningKey } from "ethers";
import { openLeg, sealDeal, SEALED_TITLE } from "./sealedTerms";

const key = (pk: string) => new SigningKey(pk).compressedPublicKey;
const O = new Wallet("0x" + "a1".repeat(32));
const A = new Wallet("0x" + "a2".repeat(32));
const P = new Wallet("0x" + "a3".repeat(32));
const OK = "0x" + "11".repeat(32);
const AK = "0x" + "22".repeat(32);
const PK = "0x" + "33".repeat(32);
const keys: Record<string, string> = { [A.address.toLowerCase()]: key(AK), [P.address.toLowerCase()]: key(PK) };

const input = () => ({
  dealId: "PO-1",
  legs: [{ legIndex: 0, title: "Goods", actorAddress: A.address, approverAddresses: [P.address], terms: { incoterms: "FOB" }, redactedFieldsForActor: [], redactedFieldsForObserver: [] }],
});

describe("sealDeal and openLeg", () => {
  it("hides title and terms, and each role opens them", async () => {
    const out = await sealDeal(input(), { address: O.address, noteKey: key(OK) }, async (w) => keys[w.toLowerCase()] ?? null);
    const leg = out.legs[0] as unknown as { title: string; terms: object; sealedTerms: unknown; legIndex: number };
    expect(leg.title).toBe(SEALED_TITLE);
    expect(leg.terms).toEqual({});
    expect(JSON.stringify(leg.sealedTerms)).not.toContain("FOB");
    const view = { legIndex: 0, sealedTerms: leg.sealedTerms } as never;
    for (const [who, pk] of [[O, OK], [A, AK], [P, PK]] as const) {
      const r = await openLeg(view, "PO-1", who.address, ["0x" + "99".repeat(32), pk]);
      expect(r).toEqual({ state: "open", title: "Goods", terms: { incoterms: "FOB" } });
    }
  });
  it("refuses to seal when a role has no published key", async () => {
    await expect(sealDeal(input(), { address: O.address, noteKey: key(OK) }, async () => null)).rejects.toThrow(/has not published a note key/);
  });
  it("reports locked and failed states, and plain legs", async () => {
    const out = await sealDeal(input(), { address: O.address, noteKey: key(OK) }, async (w) => keys[w.toLowerCase()] ?? null);
    const view = { legIndex: 0, sealedTerms: (out.legs[0] as unknown as { sealedTerms: unknown }).sealedTerms } as never;
    expect((await openLeg(view, "PO-1", A.address, [])).state).toBe("locked");
    expect((await openLeg(view, "PO-1", A.address, [OK])).state).toBe("failed");
    expect((await openLeg({ legIndex: 0 } as never, "PO-1", A.address, [])).state).toBe("plain");
  });
});
