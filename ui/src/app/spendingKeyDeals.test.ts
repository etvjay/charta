import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { spendingKeyForDeals, spendingPubKeyFromSigner } from "./spendingKey";
import { buildDeal, emptyForm } from "./dealForm";

describe("spendingKeyForDeals", () => {
  it("is the uncompressed form of the business key, and the New deal form accepts it", async () => {
    const w = new Wallet("0x" + "b7".repeat(32));
    const full = await spendingKeyForDeals(w);
    expect(full).toMatch(/^0x04[0-9a-f]{128}$/);
    expect(await spendingPubKeyFromSigner(w)).toBe(w.signingKey.compressedPublicKey);
    expect(full).toBe(w.signingKey.publicKey);
    const form = emptyForm(1_900_000_000_000);
    form.legs = [{ title: "Goods", supplier: w.address, spendingKey: full, amount: "1", approvers: w.address, approvalsNeeded: "1", terms: "" }];
    expect(buildDeal(form, 1_900_000_000_000).error).toBeUndefined();
  });
});
