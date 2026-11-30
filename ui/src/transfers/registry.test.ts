// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { SigningKey, ZeroAddress, type Signer } from "ethers";
import { checkPublishedKey, lookupNoteKey, lookupWallet, parseNoteKey, publishNoteKey, walletForKey } from "./registry";
import type { ChainConfig } from "../chain/vault";

// Test values only. No key here holds funds. The digest and signature match NoteKeyRegistry.t.sol (see noteKey.test.ts).
const NOTE_PK = "0x" + "11".repeat(32);
const REGISTRY = "0x0000000000000000000000000000000000001983";
const WALLET = "0x00000000000000000000000000000000000A11cE";
const OTHER_WALLET = "0x" + "77".repeat(20);
const NOTE_X = "0x4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa";
const NOTE_Y = "0x385b6b1b8ead809ca67454d9683fcf2ba03456d6fe2c4abe2b07f0fbdbb2f1c1";
const VECTOR_R = "0x9ce436cdb744825cc2a2b5f70aaf20b20da8dd58a8104773f5275dd5dcdb6826";
const VECTOR_S = "0x6336648229c87e5f4644dca4ca305ea5ba752862700521afb769ab0e15b39337";
// y ends in an odd digit, so the compressed key starts with 0x03.
const PUBLIC_KEY = "0x03" + NOTE_X.slice(2);
const NOTE_KEY = { privateKey: NOTE_PK, publicKey: PUBLIC_KEY };
const CONFIG: ChainConfig = { chainId: 1983, vault: "0x" + "aa".repeat(20), token: "0x" + "bb".repeat(20), noteKeyRegistry: REGISTRY };
const NOT_SHOWN = "The publish did not show up on chain. Try again.";
/** One endpoint, one try, no wait. The fake contract ignores the provider. */
const READ_ONCE = { rounds: 1, makeProvider: () => ({}) as never };

const signerAs = (address: string) => ({ getAddress: async () => address }) as unknown as Signer;

function fakeRegistry(over: { noteKeyOf?: string; walletOf?: string } = {}) {
  const publish = vi.fn(async () => ({ hash: "0xpubtx", wait: async () => ({ status: 1 }) }));
  const contract = {
    publish,
    noteKeyOf: vi.fn(async () => over.noteKeyOf ?? PUBLIC_KEY),
    walletOf: vi.fn(async () => over.walletOf ?? ZeroAddress),
  };
  const contractFactory = vi.fn(() => contract);
  return { publish, contract, contractFactory };
}

describe("note key fixture", () => {
  it("is the compressed key of the test note key", () => {
    expect(new SigningKey(NOTE_PK).compressedPublicKey).toBe(PUBLIC_KEY);
  });
});

describe("publishNoteKey", () => {
  it("publishes the signed x, y, v, r, s for this wallet and returns the transaction", async () => {
    const f = fakeRegistry();
    const out = await publishNoteKey({
      signer: signerAs(WALLET),
      config: CONFIG,
      noteKey: NOTE_KEY,
      wallet: WALLET,
      contractFactory: f.contractFactory as never,
      read: READ_ONCE,
    });
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(f.publish).toHaveBeenCalledWith(NOTE_X, NOTE_Y, 27, VECTOR_R, VECTOR_S);
    expect(out).toEqual({ txHash: "0xpubtx" });
  });

  it("says the publish did not show up when the registry has no key for the wallet", async () => {
    const f = fakeRegistry({ noteKeyOf: "0x" });
    await expect(
      publishNoteKey({ signer: signerAs(WALLET), config: CONFIG, noteKey: NOTE_KEY, wallet: WALLET, contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow(NOT_SHOWN);
  });

  it("says the publish did not show up when the registry shows a different key", async () => {
    const f = fakeRegistry({ noteKeyOf: "0x02" + "ab".repeat(32) });
    await expect(
      publishNoteKey({ signer: signerAs(WALLET), config: CONFIG, noteKey: NOTE_KEY, wallet: WALLET, contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow(NOT_SHOWN);
  });

  it("refuses a network with no registry before any wallet call", async () => {
    const f = fakeRegistry();
    await expect(
      publishNoteKey({ signer: signerAs(WALLET), config: { ...CONFIG, noteKeyRegistry: undefined }, noteKey: NOTE_KEY, wallet: WALLET, contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow("This network has no note key registry yet.");
    expect(f.contractFactory).not.toHaveBeenCalled();
  });

  it("refuses to publish for a wallet other than the connected one", async () => {
    const f = fakeRegistry();
    await expect(
      publishNoteKey({ signer: signerAs(OTHER_WALLET), config: CONFIG, noteKey: NOTE_KEY, wallet: WALLET, contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow("The connected wallet changed. Reconnect and try again.");
    expect(f.publish).not.toHaveBeenCalled();
  });
});

describe("lookupWallet", () => {
  it("returns null when no wallet published the key", async () => {
    const f = fakeRegistry({ walletOf: ZeroAddress });
    await expect(lookupWallet({ provider: {} as never, registry: REGISTRY, publicKey: PUBLIC_KEY, contractFactory: f.contractFactory as never })).resolves.toBeNull();
    expect(f.contract.walletOf).toHaveBeenCalledWith(PUBLIC_KEY);
  });

  it("returns the wallet that published the key", async () => {
    const f = fakeRegistry({ walletOf: WALLET });
    await expect(lookupWallet({ provider: {} as never, registry: REGISTRY, publicKey: PUBLIC_KEY, contractFactory: f.contractFactory as never })).resolves.toBe(WALLET);
  });
});

describe("lookupNoteKey", () => {
  it("returns null when the wallet has published no key", async () => {
    const f = fakeRegistry({ noteKeyOf: "0x" });
    await expect(lookupNoteKey({ provider: {} as never, registry: REGISTRY, wallet: WALLET, contractFactory: f.contractFactory as never })).resolves.toBeNull();
  });

  it("returns the compressed key the wallet published", async () => {
    const f = fakeRegistry();
    await expect(lookupNoteKey({ provider: {} as never, registry: REGISTRY, wallet: WALLET, contractFactory: f.contractFactory as never })).resolves.toBe(PUBLIC_KEY);
  });
});

describe("parseNoteKey", () => {
  it("returns the compressed key in lowercase, without the space around it", () => {
    expect(parseNoteKey(`  0x${PUBLIC_KEY.slice(2).toUpperCase()}\n`)).toBe(PUBLIC_KEY);
  });

  it("accepts the 0x02 prefix as well as 0x03", () => {
    const even = "0x02" + "ab".repeat(32);
    expect(parseNoteKey(even)).toBe(even);
  });

  it.each([
    ["an uncompressed key", "0x04" + "ab".repeat(64)],
    ["a short key", PUBLIC_KEY.slice(0, 40)],
    ["a key without 0x", PUBLIC_KEY.slice(2)],
    ["a key with the prefix 0x00", "0x00" + PUBLIC_KEY.slice(4)],
    ["a key with extra characters", PUBLIC_KEY + "00"],
    ["an empty string", ""],
  ])("refuses %s", (_name, text) => {
    expect(() => parseNoteKey(text)).toThrow("Paste the 33-byte note key, starting 0x02 or 0x03.");
  });
});

describe("walletForKey", () => {
  it("refuses a key in the wrong form before any contract call", async () => {
    const f = fakeRegistry();
    await expect(
      walletForKey({ config: CONFIG, publicKey: "0x04" + "ab".repeat(64), contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow("Paste the 33-byte note key, starting 0x02 or 0x03.");
    expect(f.contractFactory).not.toHaveBeenCalled();
  });

  it("refuses a network with no registry before any contract call", async () => {
    const f = fakeRegistry();
    await expect(
      walletForKey({ config: { ...CONFIG, noteKeyRegistry: undefined }, publicKey: PUBLIC_KEY, contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).rejects.toThrow("This network has no note key registry yet.");
    expect(f.contractFactory).not.toHaveBeenCalled();
  });

  it("returns null when no wallet has published the key", async () => {
    const f = fakeRegistry({ walletOf: ZeroAddress });
    await expect(walletForKey({ config: CONFIG, publicKey: PUBLIC_KEY, contractFactory: f.contractFactory as never, read: READ_ONCE })).resolves.toBeNull();
  });

  it("returns the checksummed wallet that published the key, and looks the key up in lowercase", async () => {
    const f = fakeRegistry({ walletOf: WALLET.toLowerCase() });
    await expect(
      walletForKey({ config: CONFIG, publicKey: "0x" + PUBLIC_KEY.slice(2).toUpperCase(), contractFactory: f.contractFactory as never, read: READ_ONCE })
    ).resolves.toBe(WALLET);
    expect(f.contract.walletOf).toHaveBeenCalledWith(PUBLIC_KEY);
  });
});

describe("checkPublishedKey", () => {
  const check = (contractFactory: unknown, derivedPublicKey = PUBLIC_KEY) =>
    checkPublishedKey({ provider: {} as never, registry: REGISTRY, wallet: WALLET, derivedPublicKey, contractFactory: contractFactory as never });

  it("reports none when the registry has no key for the wallet", async () => {
    const f = fakeRegistry({ noteKeyOf: "0x" });
    await expect(check(f.contractFactory)).resolves.toEqual({ state: "none" });
  });

  it("reports match when the registry shows the same key in another letter case", async () => {
    const f = fakeRegistry({ noteKeyOf: "0x" + PUBLIC_KEY.slice(2).toUpperCase() });
    await expect(check(f.contractFactory)).resolves.toEqual({ state: "match" });
  });

  it("reports different, with the key the registry shows, when it is another key", async () => {
    const other = "0x02" + "ab".repeat(32);
    const f = fakeRegistry({ noteKeyOf: other });
    await expect(check(f.contractFactory)).resolves.toEqual({ state: "different", publishedKey: other });
  });

  it("reads the key for this wallet, and sends nothing", async () => {
    const f = fakeRegistry();
    await check(f.contractFactory);
    expect(f.contract.noteKeyOf).toHaveBeenCalledWith(WALLET);
    expect(f.publish).not.toHaveBeenCalled();
  });

  it("rejects when the registry read fails, so a failed read is never read as none", async () => {
    const contract = {
      noteKeyOf: vi.fn(async () => {
        throw new Error("rpc down");
      }),
      walletOf: vi.fn(),
      publish: vi.fn(),
    };
    await expect(check(() => contract)).rejects.toThrow("rpc down");
  });
});
