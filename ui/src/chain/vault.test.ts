// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Wallet, TypedDataEncoder, id, verifyTypedData, ZeroHash } from "ethers";
import { approveTransfer, fundDeal, grantMandate, revokeMandate, signClaim, CLAIM_TYPES } from "./vault";
import { FALLBACK_GAS } from "./preflight";

const cfg = { chainId: 1983, vault: "0x" + "aa".repeat(20), token: "0x" + "bb".repeat(20) };
const fakeSigner = { getAddress: async () => "0x" + "cc".repeat(20) } as never;
const deal = {
  dealId: "d1",
  dealIdBytes32: "0x" + "11".repeat(32),
  dealSalt: "0x" + "22".repeat(32),
  dealRoot: "0x" + "33".repeat(32),
  totalAmountBaseUnits: "43500000",
  expiresAt: 1900000000,
  commitments: ["0x" + "44".repeat(32), "0x" + "55".repeat(32)],
  legThresholds: [1, 2],
};

const rpcDown = () => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "unavailable" } })));
beforeEach(() => {
  vi.stubGlobal("fetch", rpcDown());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeContracts() {
  const calls: string[] = [];
  const receipt = (hash: string) => ({ hash, wait: async () => ({ hash, status: 1 }) });
  const token = { approve: vi.fn(async (...a: unknown[]) => { calls.push("approve"); void a; return receipt("0xapprove"); }), allowance: vi.fn(async () => 0n) };
  const vaultC = {
    createAndFundDeal: vi.fn(async (...a: unknown[]) => { calls.push("fund"); void a; return receipt("0xfund"); }),
    approveTransfer: vi.fn(async () => receipt("0xapproved")),
    grantMandate: vi.fn(async () => receipt("0xmandate")),
    revokeMandate: vi.fn(async () => receipt("0xrevoked")),
  };
  const contractFactory = vi.fn((address: string) => (address === cfg.token ? token : vaultC));
  return { calls, token, vaultC, contractFactory };
}

describe("fundDeal", () => {
  it("approves the token for the vault total, then funds with the API response values", async () => {
    const f = fakeContracts();
    const out = await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    expect(f.calls).toEqual(["approve", "fund"]);
    expect(f.token.approve).toHaveBeenCalledWith(cfg.vault, 43500000n);
    expect(f.vaultC.createAndFundDeal).toHaveBeenCalledWith(
      deal.dealIdBytes32, deal.dealSalt, deal.dealRoot, 43500000n, 1900000000, deal.commitments, deal.legThresholds
    );
    expect(out).toEqual({ approveTxHash: "0xapprove", fundTxHash: "0xfund" });
  });

  it("skips approve when the allowance already covers the total", async () => {
    const f = fakeContracts();
    f.token.allowance.mockResolvedValue(50000000n);
    const out = await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    expect(f.calls).toEqual(["fund"]);
    expect(out.approveTxHash).toBeUndefined();
  });

  it("rejects a response that lacks funding fields before any wallet call", async () => {
    const f = fakeContracts();
    await expect(fundDeal({ signer: fakeSigner, config: cfg, deal: { ...deal, commitments: [] }, contractFactory: f.contractFactory as never })).rejects.toThrow(/commitments/i);
    await expect(fundDeal({ signer: fakeSigner, config: cfg, deal: { ...deal, totalAmountBaseUnits: undefined }, contractFactory: f.contractFactory as never })).rejects.toThrow(/total/i);
    expect(f.calls).toEqual([]);
  });
});

describe("approve when the wallet cannot estimate gas", () => {
  const noData = Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });

  it("retries with a fixed gas limit when the estimate fails with no revert data", async () => {
    const f = fakeContracts();
    f.token.approve.mockRejectedValueOnce(noData);
    const out = await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    expect(f.token.approve).toHaveBeenNthCalledWith(2, cfg.vault, 43500000n, { gasLimit: FALLBACK_GAS.approve });
    expect(out.fundTxHash).toBe("0xfund");
  });

  it("does not retry a real revert", async () => {
    const f = fakeContracts();
    f.token.approve.mockRejectedValue(Object.assign(new Error("reverted"), { code: "CALL_EXCEPTION", data: "0x08c379a0" }));
    await expect(fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never })).rejects.toThrow(/reverted/);
    expect(f.token.approve).toHaveBeenCalledTimes(1);
  });
});

describe("gas from the official RPC when the wallet cannot estimate", () => {
  const noData = () => Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });
  const rpcSays = (result: string) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result })));

  it("retries approve with twice the gas the official RPC estimates", async () => {
    vi.stubGlobal("fetch", rpcSays("0xb427"));
    const f = fakeContracts();
    f.token.approve.mockRejectedValueOnce(noData());
    await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    expect(f.token.approve).toHaveBeenLastCalledWith(cfg.vault, 43500000n, { gasLimit: 92238n });
  });

  it("asks the official RPC for the funding call, from the signer to the vault", async () => {
    const fetchMock = rpcSays("0x45d10");
    vi.stubGlobal("fetch", fetchMock);
    const f = fakeContracts();
    f.vaultC.createAndFundDeal.mockRejectedValueOnce(noData());
    await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(url).toBe("https://rpc4testnet.qie.digital/");
    expect(body.params[0]).toMatchObject({ from: "0x" + "cc".repeat(20), to: cfg.vault });
    expect(body.params[0].data.slice(0, 10)).toBe(id("createAndFundDeal(bytes32,bytes32,bytes32,uint256,uint64,bytes32[],uint8[])").slice(0, 10));
    expect(f.vaultC.createAndFundDeal).toHaveBeenLastCalledWith(deal.dealIdBytes32, deal.dealSalt, deal.dealRoot, 43500000n, 1900000000, deal.commitments, deal.legThresholds, { gasLimit: 571936n });
  });
});

describe("approveTransfer", () => {
  it("calls the vault and returns the tx hash", async () => {
    const f = fakeContracts();
    const digest = "0x" + "99".repeat(32);
    const out = await approveTransfer({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, legIndex: 1, transferDigest: digest, contractFactory: f.contractFactory as never });
    expect(f.vaultC.approveTransfer).toHaveBeenCalledWith(deal.dealIdBytes32, 1, digest);
    expect(out).toEqual({ txHash: "0xapproved" });
  });

  it("refuses a zero or malformed digest", async () => {
    const f = fakeContracts();
    const base = { signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, legIndex: 0, contractFactory: f.contractFactory as never };
    await expect(approveTransfer({ ...base, transferDigest: ZeroHash })).rejects.toThrow(/digest/i);
    await expect(approveTransfer({ ...base, transferDigest: "0x12" })).rejects.toThrow(/digest/i);
  });
});

describe("signClaim", () => {
  it("signs the vault's ClaimToStealth typed data, recoverable to the actor", async () => {
    const actor = Wallet.createRandom();
    const claim = { dealIdBytes32: deal.dealIdBytes32, legIndex: 0, stealthAddress: Wallet.createRandom().address, amountBaseUnits: "42000000", salt: "0x" + "77".repeat(32), deadline: 1900000000 };
    const out = await signClaim({ signer: actor, config: cfg, claim });
    const domain = { name: "ConfidentialDealVault", version: "1", chainId: 1983, verifyingContract: cfg.vault };
    const value = { dealId: claim.dealIdBytes32, legIndex: 0, stealthAddress: claim.stealthAddress, amount: 42000000n, salt: claim.salt, actor: actor.address, deadline: 1900000000 };
    expect(verifyTypedData(domain, CLAIM_TYPES, value, out.signature)).toBe(actor.address);
    expect(TypedDataEncoder.hash(domain, CLAIM_TYPES, value)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(out.actor).toBe(actor.address);
  });
});

describe("grantMandate", () => {
  it("grants the holder a leg-scoped mandate capped at the leg amount", async () => {
    const f = fakeContracts();
    const holder = "0x" + "dd".repeat(20);
    const out = await grantMandate({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, holder, legIndex: 2, maxAmountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: f.contractFactory as never });
    expect(f.vaultC.grantMandate).toHaveBeenCalledWith(deal.dealIdBytes32, holder, 4n, 42000000n, 1900000000);
    expect(out).toEqual({ txHash: "0xmandate" });
  });

  it("refuses a malformed holder address", async () => {
    const f = fakeContracts();
    await expect(grantMandate({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, holder: "0x12", legIndex: 0, maxAmountBaseUnits: "1", expiresAt: 1, contractFactory: f.contractFactory as never })).rejects.toThrow(/address/i);
  });
});

describe("other vault writes when the wallet cannot estimate gas", () => {
  const noData = () => Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });

  it("retries createAndFundDeal with its fixed gas limit and the same arguments", async () => {
    const f = fakeContracts();
    f.vaultC.createAndFundDeal.mockRejectedValueOnce(noData());
    const out = await fundDeal({ signer: fakeSigner, config: cfg, deal, contractFactory: f.contractFactory as never });
    expect(f.vaultC.createAndFundDeal).toHaveBeenCalledTimes(2);
    expect(f.vaultC.createAndFundDeal).toHaveBeenLastCalledWith(
      deal.dealIdBytes32, deal.dealSalt, deal.dealRoot, 43500000n, 1900000000, deal.commitments, deal.legThresholds, { gasLimit: FALLBACK_GAS.createDeal }
    );
    expect(out.fundTxHash).toBe("0xfund");
  });

  it("retries grantMandate with its fixed gas limit", async () => {
    const f = fakeContracts();
    f.vaultC.grantMandate.mockRejectedValueOnce(noData());
    const holder = "0x" + "dd".repeat(20);
    const out = await grantMandate({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, holder, legIndex: 0, maxAmountBaseUnits: "42000000", expiresAt: 1900000000, contractFactory: f.contractFactory as never });
    expect(f.vaultC.grantMandate).toHaveBeenLastCalledWith(deal.dealIdBytes32, holder, 1n, 42000000n, 1900000000, { gasLimit: FALLBACK_GAS.grantMandate });
    expect(out).toEqual({ txHash: "0xmandate" });
  });

  it("retries approveTransfer with its fixed gas limit", async () => {
    const f = fakeContracts();
    f.vaultC.approveTransfer.mockRejectedValueOnce(noData());
    const digest = "0x" + "99".repeat(32);
    const out = await approveTransfer({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, legIndex: 1, transferDigest: digest, contractFactory: f.contractFactory as never });
    expect(f.vaultC.approveTransfer).toHaveBeenLastCalledWith(deal.dealIdBytes32, 1, digest, { gasLimit: FALLBACK_GAS.approveTransfer });
    expect(out).toEqual({ txHash: "0xapproved" });
  });

  it("retries revokeMandate with its fixed gas limit", async () => {
    const f = fakeContracts();
    f.vaultC.revokeMandate.mockRejectedValueOnce(noData());
    const holder = "0x" + "dd".repeat(20);
    const out = await revokeMandate({ signer: fakeSigner, config: cfg, dealIdBytes32: deal.dealIdBytes32, holder, contractFactory: f.contractFactory as never });
    expect(f.vaultC.revokeMandate).toHaveBeenCalledTimes(2);
    expect(f.vaultC.revokeMandate).toHaveBeenLastCalledWith(deal.dealIdBytes32, holder, { gasLimit: FALLBACK_GAS.revokeMandate });
    expect(out).toEqual({ txHash: "0xrevoked" });
  });
});
