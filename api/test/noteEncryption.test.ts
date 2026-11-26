import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { encryptNoteEnvelope, decryptNoteEnvelope } from "../src/crypto/noteEncryption.js";

describe("Encrypted Note Envelopes (ECDH + HKDF-SHA256 + AES-256-GCM)", () => {
  it("encrypts for recipientPubKey, decrypts with recipientPrivKey, and rejects wrong key", () => {
    const recipient = Wallet.createRandom();
    const attacker = Wallet.createRandom();

    const payload = {
      dealId: "0x1234",
      legIndex: 0,
      stealthAddress: Wallet.createRandom().address,
      amountBaseUnits: "6000000000",
      salt: "0xabcd",
    };

    const packed = encryptNoteEnvelope(recipient.signingKey.compressedPublicKey, payload);
    const decrypted = decryptNoteEnvelope(recipient.privateKey, packed);
    expect(decrypted).toEqual(payload);

    expect(() => decryptNoteEnvelope(attacker.privateKey, packed)).toThrow();
  });
});
