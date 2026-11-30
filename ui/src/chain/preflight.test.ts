import { describe, expect, it, vi } from "vitest";
import { id } from "ethers";
import { FALLBACK_GAS, gasArgs, officialFit, officialGasLimit, preflight, sendWithGasFallback } from "./preflight";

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
    expect(err.message).toMatch(/with a gas limit/);
    expect(err.message).not.toMatch(/transaction=|action=|0xc5d6cb/);
  });
});

describe("officialGasLimit", () => {
  const from = "0x" + "cc".repeat(20);
  const answer = (body: unknown) => {
    const calls: { url: string; body: { method: string; params: unknown[] } }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(body));
    }) as never;
    return { calls, fetchFn };
  };

  it("returns twice the gas the official RPC estimates, for this call from the signer", async () => {
    const { calls, fetchFn } = answer({ jsonrpc: "2.0", id: 1, result: "0xb427" });
    await expect(officialGasLimit(1983, { from, to: config.token, data: "0x095ea7b3" }, fetchFn)).resolves.toBe(92238n);
    expect(calls[0].url).toBe("https://rpc4testnet.qie.digital/");
    expect(calls[0].body.method).toBe("eth_estimateGas");
    expect(calls[0].body.params[0]).toEqual({ from, to: config.token, data: "0x095ea7b3" });
  });

  it("asks the mainnet RPC on chain 1990", async () => {
    const { calls, fetchFn } = answer({ jsonrpc: "2.0", id: 1, result: "0xb427" });
    await officialGasLimit(1990, { from, to: config.token, data: "0x" }, fetchFn);
    expect(calls[0].url).toBe("https://rpc1mainnet.qie.digital/");
  });

  it("returns null when the RPC answers with an error", async () => {
    const { fetchFn } = answer({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } });
    await expect(officialGasLimit(1983, { from, to: config.token, data: "0x" }, fetchFn)).resolves.toBeNull();
  });

  it("returns null when the RPC cannot be reached or the chain has no official RPC", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as never;
    await expect(officialGasLimit(1983, { from, to: config.token, data: "0x" }, down)).resolves.toBeNull();
    await expect(officialGasLimit(999, { from, to: config.token, data: "0x" }, down)).resolves.toBeNull();
  });
});

describe("officialFit", () => {
  it("estimates the call as its ABI encodes it", async () => {
    const seen: { params: { data: string }[] }[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x64" }));
    }) as never;
    const fit = officialFit(1983, "0x" + "cc".repeat(20), config.token, ["function approve(address spender, uint256 amount) returns (bool)"], "approve", [config.vault, 5n], fetchFn);
    await expect(fit()).resolves.toBe(200n);
    expect(seen[0].params[0].data.slice(0, 10)).toBe(id("approve(address,uint256)").slice(0, 10));
  });
});

describe("sendWithGasFallback with a fitted limit", () => {
  const noEstimate = () => Object.assign(new Error("missing revert data"), { code: "CALL_EXCEPTION", data: null });

  it("retries with the fitted limit instead of the fixed one", async () => {
    const send = vi.fn().mockRejectedValueOnce(noEstimate()).mockResolvedValueOnce("0xhash");
    const fit = vi.fn(async () => 92238n);
    await expect(sendWithGasFallback(send, 777n, fit)).resolves.toBe("0xhash");
    expect(send).toHaveBeenNthCalledWith(2, { gasLimit: 92238n });
  });

  it("uses the fixed limit when the fit cannot say", async () => {
    const send = vi.fn().mockRejectedValueOnce(noEstimate()).mockResolvedValueOnce("0xhash");
    await expect(sendWithGasFallback(send, 777n, async () => null)).resolves.toBe("0xhash");
    expect(send).toHaveBeenNthCalledWith(2, { gasLimit: 777n });
  });

  it("uses the fixed limit when the fit throws", async () => {
    const send = vi.fn().mockRejectedValueOnce(noEstimate()).mockResolvedValueOnce("0xhash");
    await expect(sendWithGasFallback(send, 777n, async () => {
      throw new Error("rpc down");
    })).resolves.toBe("0xhash");
    expect(send).toHaveBeenNthCalledWith(2, { gasLimit: 777n });
  });

  it("does not fit when the wallet can estimate", async () => {
    const send = vi.fn(async () => "0xhash");
    const fit = vi.fn(async () => 1n);
    await expect(sendWithGasFallback(send, 777n, fit)).resolves.toBe("0xhash");
    expect(fit).not.toHaveBeenCalled();
  });
});

describe("gasArgs", () => {
  it("adds the overrides only when there are some", () => {
    expect(gasArgs()).toEqual([]);
    expect(gasArgs({ gasLimit: 5n })).toEqual([{ gasLimit: 5n }]);
  });
});

describe("FALLBACK_GAS", () => {
  // Gas used by each write in the stub-wallet QA run on QIE Testnet (2026-11-30), by the note key publish (publish-note-key-gas.mjs), and by the revoke in two-wallet QA run 4. Each fallback must cover at least twice.
  const MEASURED = { approve: 46119n, createDeal: 239183n, grantMandate: 122367n, approveTransfer: 135996n, zkTransfer: 504093n, zkClaim: 429653n, mint: 34050n, publishNoteKey: 120673n, revokeMandate: 38866n };
  it.each(Object.keys(MEASURED) as (keyof typeof MEASURED)[])("%s covers at least twice the measured gas", (key) => {
    expect(FALLBACK_GAS[key]).toBeGreaterThanOrEqual(2n * MEASURED[key]);
  });
  // QIE bills at least half the gas limit, so a fallback far above twice the measured gas overcharges every wallet that uses it.
  it("revokeMandate stays within twice its measured gas, rounded up to 1,000", () => {
    expect(FALLBACK_GAS.revokeMandate).toBeLessThanOrEqual(2n * MEASURED.revokeMandate + 1000n);
  });
});
