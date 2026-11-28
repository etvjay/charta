// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Wallet, verifyMessage, sha256, toUtf8Bytes } from "ethers";
import { ChartaClient, ChartaApiError } from "./client";

const wallet = Wallet.createRandom();
const view = { dealId: "d1", legs: [] };

function stubFetch(status: number, body: unknown) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
}

describe("ChartaClient", () => {
  it("signs the challenge the API builds for a GET", async () => {
    const fetchFn = stubFetch(200, view);
    const client = new ChartaClient({ baseUrl: "http://api.test/", apiKey: "k1", signer: wallet, fetchFn });
    await expect(client.getView("d1")).resolves.toEqual(view);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("http://api.test/api/deals/d1/view");
    const h = init!.headers as Record<string, string>;
    const challenge = `QIE-DEAL-API:GET:/api/deals/d1/view:${h["x-auth-timestamp"]}:${h["x-auth-nonce"]}:${sha256(toUtf8Bytes("")).slice(2)}`;
    expect(verifyMessage(challenge, h["x-wallet-signature"])).toBe(wallet.address);
    expect(h["x-wallet-address"]).toBe(wallet.address);
    expect(h["x-api-key"]).toBe("k1");
    expect(h["x-auth-nonce"].length).toBeGreaterThanOrEqual(8);
    expect(init!.body).toBeUndefined();
  });

  it("uses a fresh nonce per request", async () => {
    const fetchFn = stubFetch(200, view);
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    await client.getView("d1");
    await client.getView("d1");
    const n = fetchFn.mock.calls.map((c) => (c[1]!.headers as Record<string, string>)["x-auth-nonce"]);
    expect(n[0]).not.toBe(n[1]);
  });

  it("encodes the deal id in the path", async () => {
    const fetchFn = stubFetch(200, view);
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    await client.getView("a/b c");
    expect(fetchFn.mock.calls[0][0]).toBe("http://api.test/api/deals/a%2Fb%20c/view");
  });

  it("maps API errors to readable messages", async () => {
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn: stubFetch(404, { error: "Deal not found" }) });
    await expect(client.getView("x")).rejects.toMatchObject({ name: "ChartaApiError", statusCode: 404, message: "Deal not found" });
    const c401 = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn: stubFetch(401, { error: "Invalid or revoked API key" }) });
    await expect(c401.getView("x")).rejects.toBeInstanceOf(ChartaApiError);
  });

  it("reports an unreachable API", async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    await expect(client.getView("x")).rejects.toMatchObject({ statusCode: 0, message: expect.stringMatching(/reach the API/i) });
  });
});
