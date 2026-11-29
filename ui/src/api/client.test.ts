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
    const challenge = ["Charta API request","This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.","",`Wallet: ${wallet.address.toLowerCase()}`,`Request: GET ${"/api/deals/d1/view"}`,`Time: ${h["x-auth-timestamp"]}`,`Nonce: ${h["x-auth-nonce"]}`,`Body SHA-256: ${sha256(toUtf8Bytes("")).slice(2)}`].join("\n");
    expect(verifyMessage(challenge, h["x-wallet-signature"])).toBe(wallet.address);
    expect(h["x-wallet-address"]).toBe(wallet.address);
    expect(h["x-api-key"]).toBe("k1");
    expect(h["x-auth-nonce"].length).toBeGreaterThanOrEqual(8);
    expect(init!.body).toBeUndefined();
  });

  it("sends no API key header when none is set, so wallet-only login works", async () => {
    const fetchFn = stubFetch(200, view);
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "", signer: wallet, fetchFn });
    await client.getView("d1");
    const h = fetchFn.mock.calls[0][1]!.headers as Record<string, string>;
    expect("x-api-key" in h).toBe(false);
    expect(h["x-wallet-signature"]).toBeTruthy();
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

  it("signs a POST over the exact body bytes and sends the idempotency key", async () => {
    const fetchFn = stubFetch(200, { dealId: "d1", dealIdBytes32: "0x1" });
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    const input = { dealId: "d1", expiresAt: 1, legs: [] };
    await client.createDeal(input, "idem-1");

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("http://api.test/api/deals");
    expect(init!.method).toBe("POST");
    const h = init!.headers as Record<string, string>;
    expect(init!.body).toBe(JSON.stringify(input));
    const challenge = ["Charta API request","This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.","",`Wallet: ${wallet.address.toLowerCase()}`,`Request: POST ${"/api/deals"}`,`Time: ${h["x-auth-timestamp"]}`,`Nonce: ${h["x-auth-nonce"]}`,`Body SHA-256: ${sha256(toUtf8Bytes(init!.body as string)).slice(2)}`].join("\n");
    expect(verifyMessage(challenge, h["x-wallet-signature"])).toBe(wallet.address);
    expect(h["content-type"]).toBe("application/json");
    expect(h["idempotency-key"]).toBe("idem-1");
  });

  it("relays a claim and reads a receipt", async () => {
    const fetchFn = stubFetch(200, { txHash: "0xabc" });
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    const payload = { legIndex: 0, stealthAddress: "0x1", amountBaseUnits: "5", salt: "0x2", deadline: 9, signature: "0x3" };
    await expect(client.relayClaim("d 1", payload)).resolves.toEqual({ txHash: "0xabc" });
    expect(fetchFn.mock.calls[0][0]).toBe("http://api.test/api/deals/d%201/relay-claim");
    expect(fetchFn.mock.calls[0][1]!.body).toBe(JSON.stringify(payload));
    await client.getReceipt("d 1", 2);
    expect(fetchFn.mock.calls[1][0]).toBe("http://api.test/api/deals/d%201/receipt?legIndex=2");
  });

  it("reports an unreachable API", async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const client = new ChartaClient({ baseUrl: "http://api.test", apiKey: "k", signer: wallet, fetchFn });
    await expect(client.getView("x")).rejects.toMatchObject({ statusCode: 0, message: expect.stringMatching(/reach the API/i) });
  });
});
