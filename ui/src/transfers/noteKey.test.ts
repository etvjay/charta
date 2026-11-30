// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Wallet, keccak256, type Signer } from "ethers";
import { assertStableSigning, deriveNoteKey, registryDigest, signRegistryPublish } from "./noteKey";

// Test keys only. Neither key holds funds. The digest and signature are the ones NoteKeyRegistry.t.sol checks.
const NOTE_PK = "0x" + "11".repeat(32);
const REGISTRY = "0x0000000000000000000000000000000000001983";
const WALLET = "0x00000000000000000000000000000000000A11cE";
const CHAIN_ID = 1983;
const VECTOR_DIGEST = "0x41fd14a682ae960c354d3114accd00ef2ab50cd80503571a17a520603cd56e7a";
const NOTE_X = "0x4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa";
const NOTE_Y = "0x385b6b1b8ead809ca67454d9683fcf2ba03456d6fe2c4abe2b07f0fbdbb2f1c1";
const VECTOR_R = "0x9ce436cdb744825cc2a2b5f70aaf20b20da8dd58a8104773f5275dd5dcdb6826";
const VECTOR_S = "0x6336648229c87e5f4644dca4ca305ea5ba752862700521afb769ab0e15b39337";

const UNSTABLE = "This wallet signs differently each time, so it cannot hold confidential notes.";
const FIXED_SIGNATURE = "0x" + "11".repeat(65);
// Compressed public key of keccak256(FIXED_SIGNATURE). Computed with independent secp256k1 arithmetic and checked against ethers.
const FIXED_PUBLIC_KEY = "0x02412e7f83dcb6554d15b158f0bbf64526048594baf3b850a0a8c400f14f84ad9d";

/** A signer that returns the given signatures in order, then keeps returning the last one. */
function scriptedSigner(address: string, signatures: string[]) {
  let calls = 0;
  const signMessage = vi.fn(async () => signatures[Math.min(calls++, signatures.length - 1)]);
  const signer = { getAddress: async () => address, signMessage } as unknown as Signer;
  return { signer, signMessage };
}

describe("assertStableSigning", () => {
  it("passes a wallet that signs the same way twice", async () => {
    const wallet = new Wallet("0x" + "21".repeat(32));
    const spy = vi.spyOn(wallet, "signMessage");
    await expect(assertStableSigning(wallet)).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("refuses a wallet that signs differently each time, with the exact message", async () => {
    const { signer, signMessage } = scriptedSigner("0x" + "31".repeat(20), ["0xaa", "0xbb"]);
    await expect(assertStableSigning(signer)).rejects.toThrow(new Error(UNSTABLE));
    expect(signMessage).toHaveBeenCalledTimes(2);
  });

  it("does not sign again for an address that already passed", async () => {
    const wallet = new Wallet("0x" + "22".repeat(32));
    const spy = vi.spyOn(wallet, "signMessage");
    await assertStableSigning(wallet);
    await assertStableSigning(wallet);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("checks a wallet again after a failed check", async () => {
    const { signer, signMessage } = scriptedSigner("0x" + "41".repeat(20), ["0xaa", "0xbb", "0xcc", "0xcc"]);
    await expect(assertStableSigning(signer)).rejects.toThrow(new Error(UNSTABLE));
    await expect(assertStableSigning(signer)).resolves.toBeUndefined();
    expect(signMessage).toHaveBeenCalledTimes(4);
  });
});

describe("deriveNoteKey", () => {
  it("gives a fixed public key for a fixed signature", async () => {
    const { signer } = scriptedSigner("0x" + "51".repeat(20), [FIXED_SIGNATURE]);
    const key = await deriveNoteKey(signer);
    expect(key.privateKey).toBe(keccak256(FIXED_SIGNATURE));
    expect(key.publicKey).toBe(FIXED_PUBLIC_KEY);
  });
});

describe("registry digest and publish signature", () => {
  it("matches the digest and signature that NoteKeyRegistry.t.sol checks", () => {
    expect(registryDigest(CHAIN_ID, REGISTRY, WALLET)).toBe(VECTOR_DIGEST);
    expect(signRegistryPublish(NOTE_PK, CHAIN_ID, REGISTRY, WALLET)).toEqual({
      x: NOTE_X,
      y: NOTE_Y,
      v: 27,
      r: VECTOR_R,
      s: VECTOR_S,
    });
  });
});
