import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { ChartaClient, DEFAULT_CONFIG_URL } from "../src/index.js";

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

function router(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    const hit = Object.keys(routes).find((k) => url.startsWith(k));
    if (!hit) throw new Error("unexpected " + url);
    return routes[hit]();
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe("zero-config client", () => {
  it("finds the hosted API from the published config and sends no empty API key", async () => {
    const { calls, fetchFn } = router({
      [DEFAULT_CONFIG_URL]: () => json({ apiUrl: "https://api.example/" }),
      "https://api.example/api/deals": () => json({ total: 0, limit: 20, offset: 0, deals: [] }),
    });
    const client = new ChartaClient({ signer: Wallet.createRandom(), fetchFn });
    await client.listDeals();
    await client.listDeals();
    const api = calls.filter((c) => c.url.startsWith("https://api.example"));
    expect(api).toHaveLength(2);
    const headers = api[0].init.headers as Record<string, string>;
    expect(headers).not.toHaveProperty("x-api-key");
    expect(headers["x-wallet-address"]).toMatch(/^0x/);
    // The config is read once per client.
    expect(calls.filter((c) => c.url === DEFAULT_CONFIG_URL)).toHaveLength(1);
  });

  it("uses an explicit baseUrl without reading the config, and still sends a given key", async () => {
    const { calls, fetchFn } = router({ "https://own.example/api/deals": () => json({ deals: [] }) });
    const client = new ChartaClient({ baseUrl: "https://own.example", apiKey: "k1", signer: Wallet.createRandom(), fetchFn });
    await client.listDeals();
    expect(calls).toHaveLength(1);
    expect((calls[0].init.headers as Record<string, string>)["x-api-key"]).toBe("k1");
  });

  it("picks the mainnet API when network is mainnet, and refuses to fall back to testnet", async () => {
    const both = router({
      [DEFAULT_CONFIG_URL]: () => json({ apiUrl: "https://test.example", mainnetApiUrl: "https://main.example/" }),
      "https://main.example/api/deals": () => json({ deals: [] }),
    });
    await new ChartaClient({ signer: Wallet.createRandom(), network: "mainnet", fetchFn: both.fetchFn }).listDeals();
    expect(both.calls.some((c) => c.url.startsWith("https://main.example/api/deals"))).toBe(true);
    expect(both.calls.some((c) => c.url.startsWith("https://test.example"))).toBe(false);

    const onlyTest = router({ [DEFAULT_CONFIG_URL]: () => json({ apiUrl: "https://test.example" }) });
    await expect(new ChartaClient({ signer: Wallet.createRandom(), network: "mainnet", fetchFn: onlyTest.fetchFn }).listDeals()).rejects.toThrow(/mainnet/);
  });

  it("explains itself when the config cannot be read or is unsafe", async () => {
    const down = router({ [DEFAULT_CONFIG_URL]: () => json({}, 503) });
    await expect(new ChartaClient({ signer: Wallet.createRandom(), fetchFn: down.fetchFn }).listDeals()).rejects.toThrow(/baseUrl/);
    const bad = router({ [DEFAULT_CONFIG_URL]: () => json({ apiUrl: "javascript:alert(1)" }) });
    await expect(new ChartaClient({ signer: Wallet.createRandom(), fetchFn: bad.fetchFn }).listDeals()).rejects.toThrow(/baseUrl/);
  });
});
