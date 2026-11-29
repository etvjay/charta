import { describe, expect, it } from "vitest";
import { preflight } from "./preflight";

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
