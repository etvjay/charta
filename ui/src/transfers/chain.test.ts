// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { Wallet } from "ethers";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { createConfidentialDeal, mintTestQusdc, splitNote, withdrawNote } from "./chain";
import { FALLBACK_GAS } from "../chain/preflight";
import { decryptNote, noteCommitment } from "./notes";
import { creatorNoteSecrets, recoverCreatorNotes } from "./recovery";
import type { ClaimInput, JoinSplitInput } from "./prove";

const config = { chainId: 1983, vault: "0x" + "aa".repeat(20), token: "0x" + "bb".repeat(20) };
// Throwaway note key for these tests. It holds no funds.
const NOTE_KEY = "0x" + "11".repeat(32);
const CLAIM_WASM = fileURLToPath(new URL("../../../circuits/build/deal_claim_js/deal_claim.wasm", import.meta.url));
const WASM = fileURLToPath(new URL("../../../circuits/build/joinsplit_js/joinsplit.wasm", import.meta.url));
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "unavailable" } }))));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeContracts(allowance = 0n, failFirst: string[] = []) {
  const calls: { name: string; args: unknown[] }[] = [];
  const pending = [...failFirst];
  const tx = (name: string) => async (...args: unknown[]) => {
    calls.push({ name, args });
    const i = pending.indexOf(name);
    if (i >= 0) {
      pending.splice(i, 1);
      throw Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });
    }
    return { hash: "0x" + name, wait: async () => ({}) };
  };
  const factory = (_a: string, abi: readonly string[]) =>
    abi.some((x) => x.includes("allowance"))
      ? { approve: tx("approve"), allowance: async () => allowance }
      : {
          createAndFundDeal: tx("createAndFundDeal"),
          grantMandate: tx("grantMandate"),
          approveTransfer: tx("approveTransfer"),
          joinSplitApprovalDigest: async () => "0x" + "d1".repeat(32),
          transferConfidentialNoteWithZKProof: tx("transfer"),
          claimApprovalDigest: async (...a: unknown[]) => {
            calls.push({ name: "claimDigest", args: a });
            return "0x" + "c1".repeat(32);
          },
          claimWithZKProof: tx("claim"),
        };
  return { calls, factory: factory as never };
}

describe("createConfidentialDeal", () => {
  it("approves, funds with the note commitment, and grants the creator a mandate", async () => {
    const signer = Wallet.createRandom();
    const { calls, factory } = fakeContracts();
    const out = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: factory });
    expect(calls.map((c) => c.name)).toEqual(["approve", "createAndFundDeal", "grantMandate"]);
    const create = calls[1].args;
    expect(create[0]).toBe(out.dealId);
    expect(create[2]).toBe(noteCommitment(out.note));
    expect(create[4]).toBe(1900000000);
    expect(create[5]).toEqual([noteCommitment(out.note)]);
    expect(calls[2].args.slice(0, 4)).toEqual([out.dealId, signer.address, 1n, 42000000n]);
  });

  it("skips the approval when the allowance already covers it", async () => {
    const { calls, factory } = fakeContracts(10n ** 12n);
    await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer: Wallet.createRandom(), config, amountBaseUnits: "1", expiresAt: 1900000000, contractFactory: factory });
    expect(calls.map((c) => c.name)).toEqual(["createAndFundDeal", "grantMandate"]);
  });

  it("derives the first note's salt and secret from the note key and the deal ID", async () => {
    const { factory } = fakeContracts();
    const out = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer: Wallet.createRandom(), config, amountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: factory });
    expect(out.note.salt).toBe(creatorNoteSecrets(NOTE_KEY, out.dealId).salt);
    expect(out.note.secret).toBe(creatorNoteSecrets(NOTE_KEY, out.dealId).secret);
  });

  it("gives the creator back the same note from the scan after a reload", async () => {
    const signer = Wallet.createRandom();
    const { factory } = fakeContracts();
    const out = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: factory });
    const recovered = await recoverCreatorNotes({
      creator: signer.address,
      noteKeyPrivateKey: NOTE_KEY,
      funded: [{ dealId: out.dealId, originator: signer.address, dealRoot: noteCommitment(out.note), totalFunded: "42000000", legCount: 1 }],
      vault: { isCommitmentActive: async () => true },
    });
    expect(recovered).toEqual([out.note]);
  });

  it("rejects a zero amount before sending anything", async () => {
    const { calls, factory } = fakeContracts();
    await expect(createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer: Wallet.createRandom(), config, amountBaseUnits: "0", expiresAt: 1, contractFactory: factory })).rejects.toThrow(/above zero/);
    expect(calls).toHaveLength(0);
  });
});

describe("splitNote", () => {
  async function setup() {
    const signer = Wallet.createRandom();
    const recipient = Wallet.createRandom();
    const own = Wallet.createRandom();
    const fake = fakeContracts(10n ** 12n);
    const created = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "10000000000", expiresAt: 1900000000, contractFactory: fake.factory });
    fake.calls.length = 0;
    return { signer, recipient, own, fake, note: created.note };
  }

  it("proves with inputs that satisfy the real JoinSplit circuit, then sends the transfer", async () => {
    const { signer, recipient, own, fake, note } = await setup();
    let seen: JoinSplitInput | undefined;
    const prover = vi.fn(async (i: JoinSplitInput) => {
      seen = i;
      return { proof: "0xproof", publicInputs: [] };
    });
    const out = await splitNote({
      signer, config, note, sendAmountBaseUnits: "6000000000", recipientAddress: recipient.address,
      recipientNoteKey: recipient.signingKey.compressedPublicKey, ownNoteKey: own.signingKey.compressedPublicKey,
      prover, contractFactory: fake.factory,
    });
    expect(fake.calls.map((c) => c.name)).toEqual(["approveTransfer", "transfer"]);
    expect(out.sent.amountBaseUnits).toBe("6000000000");
    expect(out.change.amountBaseUnits).toBe("4000000000");
    const sendArgs = fake.calls[1].args;
    expect(sendArgs[2]).toBe(noteCommitment(note));
    expect(sendArgs[4]).toEqual([noteCommitment(out.sent), noteCommitment(out.change)]);
    expect(sendArgs[6]).toBe("0xproof");
    // The recipient and the sender can each read their own note from what goes on chain.
    const [enc0, enc1] = sendArgs[5] as string[];
    expect((await decryptNote(recipient.privateKey, enc0)).amountBaseUnits).toBe("6000000000");
    expect((await decryptNote(own.privateKey, enc1)).amountBaseUnits).toBe("4000000000");

    if (existsSync(WASM)) {
      const snarkjs = createRequire(new URL("../../../circuits/package.json", import.meta.url))("snarkjs");
      const wtns = { type: "mem" };
      await snarkjs.wtns.calculate(seen, WASM, wtns);
    }
  }, 60000);

  it.each([
    ["an amount equal to the note", "10000000000", /less than the note/],
    ["a zero amount", "0", /above zero/],
  ])("rejects %s without sending", async (_n, amount, msg) => {
    const { signer, recipient, own, fake, note } = await setup();
    await expect(
      splitNote({ signer, config, note, sendAmountBaseUnits: amount, recipientAddress: recipient.address, recipientNoteKey: recipient.signingKey.compressedPublicKey, ownNoteKey: own.signingKey.compressedPublicKey, prover: vi.fn(), contractFactory: fake.factory })
    ).rejects.toThrow(msg);
    expect(fake.calls).toHaveLength(0);
  });

  it("rejects a bad recipient address", async () => {
    const { signer, own, fake, note } = await setup();
    await expect(
      splitNote({ signer, config, note, sendAmountBaseUnits: "1", recipientAddress: "0x12", recipientNoteKey: own.signingKey.compressedPublicKey, ownNoteKey: own.signingKey.compressedPublicKey, prover: vi.fn(), contractFactory: fake.factory })
    ).rejects.toThrow(/not valid/);
  });
});

describe("withdrawNote", () => {
  it("approves the claim digest, proves with inputs the real claim circuit accepts, then claims to the note address", async () => {
    const signer = Wallet.createRandom();
    const fake = fakeContracts(10n ** 12n);
    const created = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "7000000", expiresAt: 1900000000, contractFactory: fake.factory });
    fake.calls.length = 0;
    let seen: ClaimInput | undefined;
    const prover = vi.fn(async (i: ClaimInput) => {
      seen = i;
      return { proof: "0xclaimproof", publicInputs: ["0x" + "01".repeat(32)] };
    });
    const note = created.note;
    const out = await withdrawNote({ signer, config, note, prover, contractFactory: fake.factory });
    expect(fake.calls.map((c) => c.name)).toEqual(["claimDigest", "approveTransfer", "claim"]);
    expect(fake.calls[1].args).toEqual([note.dealId, note.legIndex, "0x" + "c1".repeat(32)]);
    const claim = fake.calls[2].args;
    expect(claim[2]).toBe(noteCommitment(note));
    expect(claim[4]).toBe(note.stealthAddress);
    expect(claim[5]).toBe(7000000n);
    expect(claim[6]).toBe("0xclaimproof");
    expect(out.txHash).toBe("0xclaim");

    if (existsSync(CLAIM_WASM)) {
      const snarkjs = createRequire(new URL("../../../circuits/package.json", import.meta.url))("snarkjs");
      await snarkjs.wtns.calculate(seen, CLAIM_WASM, { type: "mem" });
    }
  }, 60000);

  it("does not send the claim when proving fails", async () => {
    const signer = Wallet.createRandom();
    const fake = fakeContracts(10n ** 12n);
    const created = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "1", expiresAt: 1900000000, contractFactory: fake.factory });
    fake.calls.length = 0;
    await expect(withdrawNote({ signer, config, note: created.note, prover: async () => { throw new Error("no proof"); }, contractFactory: fake.factory })).rejects.toThrow(/no proof/);
    expect(fake.calls.map((c) => c.name)).not.toContain("claim");
  });
});

describe("mintTestQusdc", () => {
  it("mints test tokens to the signer on testnet", async () => {
    const signer = Wallet.createRandom();
    const calls: unknown[][] = [];
    const factory = ((_a: string, _abi: unknown, _s: unknown) => ({ mint: async (...a: unknown[]) => { calls.push(a); return { hash: "0xmint", wait: async () => ({}) }; } })) as never;
    const out = await mintTestQusdc({ signer, config, amountBaseUnits: "100000000", contractFactory: factory });
    expect(calls).toEqual([[signer.address, 100000000n]]);
    expect(out.txHash).toBe("0xmint");
  });

  it("refuses on mainnet and sends nothing", async () => {
    const calls: unknown[][] = [];
    const factory = (() => ({ mint: async (...a: unknown[]) => { calls.push(a); } })) as never;
    await expect(mintTestQusdc({ signer: Wallet.createRandom(), config: { ...config, chainId: 1990 }, amountBaseUnits: "1", contractFactory: factory })).rejects.toThrow(/testnet/i);
    expect(calls).toHaveLength(0);
  });

  it("retries the mint with its fixed gas limit when the wallet cannot estimate", async () => {
    const signer = Wallet.createRandom();
    const calls: unknown[][] = [];
    const factory = (() => ({
      mint: async (...a: unknown[]) => {
        calls.push(a);
        if (calls.length === 1) throw Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });
        return { hash: "0xmint", wait: async () => ({}) };
      },
    })) as never;
    const out = await mintTestQusdc({ signer, config, amountBaseUnits: "100000000", contractFactory: factory });
    expect(calls).toEqual([[signer.address, 100000000n], [signer.address, 100000000n, { gasLimit: FALLBACK_GAS.mint }]]);
    expect(out.txHash).toBe("0xmint");
  });
});

describe("wallet writes when the wallet cannot estimate gas", () => {
  it("createConfidentialDeal retries approve, create, and grant with their fixed gas limits", async () => {
    const { calls, factory } = fakeContracts(0n, ["approve", "createAndFundDeal", "grantMandate"]);
    await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer: Wallet.createRandom(), config, amountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: factory });
    expect(calls.map((c) => c.name)).toEqual(["approve", "approve", "createAndFundDeal", "createAndFundDeal", "grantMandate", "grantMandate"]);
    expect(calls[0].args).toHaveLength(2);
    expect(calls[1].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.approve });
    expect(calls[3].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.createDeal });
    expect(calls[5].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.grantMandate });
  });

  it("sends the approval with twice the gas the official RPC estimates", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0xb427" }))));
    const { calls, factory } = fakeContracts(0n, ["approve"]);
    await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer: Wallet.createRandom(), config, amountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: factory });
    expect(calls[1].args.at(-1)).toEqual({ gasLimit: 92238n });
  });

  it("splitNote retries the approval and the transfer with their fixed gas limits", async () => {
    const signer = Wallet.createRandom();
    const recipient = Wallet.createRandom();
    const own = Wallet.createRandom();
    const fake = fakeContracts(10n ** 12n, ["approveTransfer", "transfer"]);
    const created = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "10000000000", expiresAt: 1900000000, contractFactory: fake.factory });
    fake.calls.length = 0;
    await splitNote({
      signer, config, note: created.note, sendAmountBaseUnits: "6000000000", recipientAddress: recipient.address,
      recipientNoteKey: recipient.signingKey.compressedPublicKey, ownNoteKey: own.signingKey.compressedPublicKey,
      prover: vi.fn(async () => ({ proof: "0xproof", publicInputs: [] })), contractFactory: fake.factory,
    });
    expect(fake.calls.map((c) => c.name)).toEqual(["approveTransfer", "approveTransfer", "transfer", "transfer"]);
    expect(fake.calls[1].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.approveTransfer });
    expect(fake.calls[3].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.zkTransfer });
  });

  it("withdrawNote retries the approval and the claim with their fixed gas limits", async () => {
    const signer = Wallet.createRandom();
    const fake = fakeContracts(10n ** 12n, ["approveTransfer", "claim"]);
    const created = await createConfidentialDeal({ noteKeyPrivateKey: NOTE_KEY, signer, config, amountBaseUnits: "7000000", expiresAt: 1900000000, contractFactory: fake.factory });
    fake.calls.length = 0;
    await withdrawNote({ signer, config, note: created.note, prover: vi.fn(async () => ({ proof: "0xclaimproof", publicInputs: [] })), contractFactory: fake.factory });
    expect(fake.calls.map((c) => c.name)).toEqual(["claimDigest", "approveTransfer", "approveTransfer", "claim", "claim"]);
    expect(fake.calls[2].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.approveTransfer });
    expect(fake.calls[4].args.at(-1)).toEqual({ gasLimit: FALLBACK_GAS.zkClaim });
  });
});
