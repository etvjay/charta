import { describe, expect, it, vi } from "vitest";
import { FALLBACK_GAS, gasArgs, preflight, sendWithGasFallback } from "./preflight";

const config = { chainId: 1983, vault: "0x" + "11".repeat(20), token: "0x" + "22".repeat(20) };

function signerOn(chainIdHex: string, code: Record<string, string> = {}) {
  return {
    provider: {
      send: async (m: string) => (m === "eth_chainId" ? chainIdHex : null),
      getCode: async (a: string) => code[a] ?? "0x6080",
    },
  } as never;
}

describe("preflight", () => {
  it("passes when the wallet is on the right chain and the contracts exist", async () => {
    await expect(preflight(signerOn("0x7bf"), config, [{ address: config.token, label: "token" }])).resolves.toBeUndefined();
  });

  it("says which chain the wallet is on when it is the wrong one", async () => {
    await expect(preflight(signerOn("0x7c6"), config)).rejects.toThrow(/wallet is on chain 1990.*chain 1983/);
  });

  it("explains an empty contract instead of surfacing missing revert data", async () => {
    const s = signerOn("0x7bf", { [config.token]: "0x" });
    await expect(preflight(s, config, [{ address: config.token, label: "QUSDC token" }])).rejects.toThrow(/No QUSDC token contract.*Add network/);
  });

  it("adds the wallet's block height and the official one when a contract looks missing", async () => {
    const s = { provider: { send: async (m: string) => (m === "eth_chainId" ? "0x7bf" : "0x10"), getCode: async () => "0x" } } as never;
    const fetchFn = (async () => new Response(JSON.stringify({ result: "0x99" }))) as never;
    await expect(preflight(s, config, [{ address: config.token, label: "QUSDC token" }], fetchFn)).rejects.toThrow(/block 16.*block 153/);
  });

  it("says the wallet is really on the other QIE network when its block height matches that network", async () => {
    const s = { provider: { send: async (m: string) => (m === "eth_chainId" ? "0x7bf" : "0xbb0000"), getCode: async () => "0x" } } as never;
    const fetchFn = (async (url: string) => new Response(JSON.stringify({ result: url.includes("mainnet") ? "0xbb0100" : "0x994000" }))) as never;
    await expect(preflight(s, config, [{ address: config.token, label: "QUSDC token" }], fetchFn)).rejects.toThrow(/answers like QIE Mainnet/);
  });

  it("names the wallet's RPC as the problem when it cannot read the contract", async () => {
    const s = { provider: { send: async () => "0x7bf", getCode: async () => { throw new Error('could not coalesce error (error={ "code": -32603, "message": "rpc error" })'); } } } as never;
    await expect(preflight(s, config, [{ address: config.token, label: "QUSDC token" }])).rejects.toThrow(/could not read QIE Testnet.*https:\/\/rpc4testnet\.qie\.digital\//);
  });

  it("skips the checks for a signer without a provider", async () => {
    await expect(preflight({} as never, config, [{ address: config.token, label: "token" }])).resolves.toBeUndefined();
  });
});

describe("sendWithGasFallback", () => {
  const noEstimate = () =>
    Object.assign(new Error('missing revert data (action="estimateGas", data=null, reason=null, transaction={ "data": "0xc5d6cb" })'), {
      code: "CALL_EXCEPTION",
      data: null,
      shortMessage: "missing revert data",
      info: { error: { code: -32603, message: "internal error" } },
    });

  it("sends once with no gas override when the wallet can estimate", async () => {
    const send = vi.fn(async () => "0xhash");
    await expect(sendWithGasFallback(send, 777n)).resolves.toBe("0xhash");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith();
  });

  it("retries once with the fixed gas limit when the estimate fails with no revert data", async () => {
    const send = vi.fn().mockRejectedValueOnce(noEstimate()).mockResolvedValueOnce("0xhash");
    await expect(sendWithGasFallback(send, 777n)).resolves.toBe("0xhash");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(2, { gasLimit: 777n });
  });

  it("treats empty revert data the same as missing revert data", async () => {
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error("x"), { code: "CALL_EXCEPTION", data: "0x" })).mockResolvedValueOnce("0xhash");
    await expect(sendWithGasFallback(send, 1n)).resolves.toBe("0xhash");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not retry a real revert", async () => {
    const send = vi.fn().mockRejectedValue(Object.assign(new Error("execution reverted"), { code: "CALL_EXCEPTION", data: "0x08c379a0" }));
    await expect(sendWithGasFallback(send, 1n)).rejects.toThrow(/execution reverted/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not retry when the user rejects the wallet prompt", async () => {
    const send = vi.fn().mockRejectedValue(Object.assign(new Error("user rejected the request"), { code: 4001 }));
    await expect(sendWithGasFallback(send, 1n)).rejects.toThrow(/user rejected/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reports the wallet's own answers when the retry fails too, without the transaction dump", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(noEstimate())
      .mockRejectedValueOnce(
        Object.assign(new Error('could not coalesce error (transaction={"data":"0xc5d6cb"})'), {
          code: "UNKNOWN_ERROR",
          info: { error: { code: -32000, message: "insufficient funds for gas * price + value" } },
        })
      );
    const err = (await sendWithGasFallback(send, 1n).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/internal error/);
    expect(err.message).toMatch(/insufficient funds for gas \* price \+ value/);
    expect(err.message).toMatch(/fixed gas limit/);
    expect(err.message).not.toMatch(/transaction=|action=|0xc5d6cb/);
  });
});

describe("gasArgs", () => {
  it("adds the overrides only when there are some", () => {
    expect(gasArgs()).toEqual([]);
    expect(gasArgs({ gasLimit: 5n })).toEqual([{ gasLimit: 5n }]);
  });
});

describe("FALLBACK_GAS", () => {
  // Gas used by each write in the stub-wallet QA run on QIE Testnet (2026-11-30). Each fallback must cover at least twice.
  const MEASURED = { approve: 46119n, createDeal: 239183n, grantMandate: 122367n, approveTransfer: 135996n, zkTransfer: 504093n, zkClaim: 429653n, mint: 34050n };
  it.each(Object.keys(MEASURED) as (keyof typeof MEASURED)[])("%s covers at least twice the measured gas", (key) => {
    expect(FALLBACK_GAS[key]).toBeGreaterThanOrEqual(2n * MEASURED[key]);
  });
});
