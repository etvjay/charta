import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { spendingPubKeyFromSigner } from "./spendingKey";

describe("spendingPubKeyFromSigner", () => {
  it("returns the wallet's compressed public key from one signature", async () => {
    const w = new Wallet("0x" + "11".repeat(32));
    expect(await spendingPubKeyFromSigner(w)).toBe(w.signingKey.compressedPublicKey);
  });
});
