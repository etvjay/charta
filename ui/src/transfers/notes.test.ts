// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Wallet } from "ethers";
import { createRequire } from "node:module";
import { computeDealId, decryptNote, encryptNote, noteCommitment, noteNullifier, notesHash } from "./notes";

const require = createRequire(new URL("../../../api/package.json", import.meta.url));
const payload = { dealId: "0x" + "12".repeat(31), legIndex: 0, stealthAddress: "0x" + "11".repeat(20), amountBaseUnits: "6000000000", salt: "222333444555", secret: "987654321" };

describe("note crypto", () => {
  it("round-trips an encrypted note", async () => {
    const w = Wallet.createRandom();
    const enc = await encryptNote(w.signingKey.compressedPublicKey, payload);
    expect(await decryptNote(w.privateKey, enc)).toEqual(payload);
  });

  it("is readable by the API's note decryptor, and reads the API's output", async () => {
    const { encryptNoteEnvelope, decryptNoteEnvelope } = await import("../../../api/src/crypto/noteEncryption");
    void require;
    const w = Wallet.createRandom();
    expect(decryptNoteEnvelope(w.privateKey, await encryptNote(w.signingKey.compressedPublicKey, payload))).toEqual(payload);
    expect(await decryptNote(w.privateKey, encryptNoteEnvelope(w.signingKey.compressedPublicKey, payload))).toEqual(payload);
  });

  it("rejects a tampered ciphertext", async () => {
    const w = Wallet.createRandom();
    const enc = await encryptNote(w.signingKey.compressedPublicKey, payload);
    const bad = enc.slice(0, -2) + (enc.endsWith("00") ? "01" : "00");
    await expect(decryptNote(w.privateKey, bad)).rejects.toThrow();
  });

  it("matches the circuit's Poseidon commitment and nullifier (fixture from circomlibjs)", async () => {
    const { buildPoseidon } = require("circomlibjs");
    const p = await buildPoseidon();
    const n = { dealId: "123456789", legIndex: 0, stealthAddress: "0x" + "11".repeat(20), amountBaseUnits: "10000000000", salt: "111" };
    const c = BigInt(noteCommitment(n));
    expect(c).toBe(p.F.toObject(p([123456789n, 0n, BigInt(n.stealthAddress), 10000000000n, 111n])));
    expect(BigInt(noteNullifier(noteCommitment(n), "222"))).toBe(p.F.toObject(p([c, 222n])));
  });

  it("derives deal ids and notes hashes below 2^253", () => {
    expect(BigInt(computeDealId("0x" + "11".repeat(20), "0x" + "22".repeat(32))) < 2n ** 253n).toBe(true);
    expect(notesHash("0x1234", "0x5678") < 2n ** 253n).toBe(true);
  });
});
