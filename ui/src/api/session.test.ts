// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Wallet } from "ethers";
import { ChartaClient } from "./client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function server(opts: { sessionStatus?: number; expireFirst?: boolean } = {}) {
  let sessions = 0;
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(url), headers });
    if (String(url).endsWith("/api/auth/session")) {
      if (opts.sessionStatus && opts.sessionStatus !== 200) return json(opts.sessionStatus, { error: "no" });
      sessions += 1;
      return json(200, { token: "tok" + sessions, expiresAt: Date.now() + 3_600_000 });
    }
    if (opts.expireFirst && headers["x-session-token"] === "tok1") return json(401, { error: "Invalid or expired session" });
    return json(200, { deals: [], total: 0 });
  });
  return { fetchFn, calls, sessionCount: () => sessions };
}

const mk = (wallet: { getAddress(): Promise<string>; signMessage(m: string): Promise<string> }, base: string, fetchFn: typeof fetch) => new ChartaClient({ baseUrl: base, apiKey: "", signer: wallet, fetchFn, useSessions: true });

describe("wallet session in the UI client", () => {
  it("signs every request when sessions are not switched on", async () => {
    const wallet = Wallet.createRandom();
    const s = server();
    const signSpy = vi.spyOn(wallet, "signMessage");
    const client = new ChartaClient({ baseUrl: "http://off.test", apiKey: "", signer: wallet, fetchFn: s.fetchFn as never });
    await client.listDeals();
    await client.listDeals();
    expect(signSpy).toHaveBeenCalledTimes(2);
    expect(s.calls.some((c) => c.url.endsWith("/api/auth/session"))).toBe(false);
  });

  it("signs once, then reuses the token across requests and client instances", async () => {
    const wallet = Wallet.createRandom();
    const s = server();
    const signSpy = vi.spyOn(wallet, "signMessage");
    await mk(wallet, "http://one.test", s.fetchFn as never).listDeals();
    await mk(wallet, "http://one.test", s.fetchFn as never).listDeals();
    await mk(wallet, "http://one.test", s.fetchFn as never).listDeals();
    expect(signSpy).toHaveBeenCalledTimes(1);
    const data = s.calls.filter((c) => c.url.includes("/api/deals"));
    expect(data).toHaveLength(3);
    expect(data.every((c) => c.headers["x-session-token"] === "tok1" && !c.headers["x-wallet-signature"])).toBe(true);
  });

  it("still signs every onboarding request", async () => {
    const wallet = Wallet.createRandom();
    const s = server();
    const signSpy = vi.spyOn(wallet, "signMessage");
    const client = mk(wallet, "http://two.test", s.fetchFn as never);
    await client.listApiKeys().catch(() => undefined);
    await client.listApiKeys().catch(() => undefined);
    expect(signSpy).toHaveBeenCalledTimes(2);
    expect(s.calls.every((c) => !c.headers["x-session-token"])).toBe(true);
  });

  it("starts a new session when the server says the old one expired", async () => {
    const wallet = Wallet.createRandom();
    const s = server({ expireFirst: true });
    await expect(mk(wallet, "http://three.test", s.fetchFn as never).listDeals()).resolves.toEqual({ deals: [], total: 0 });
    expect(s.sessionCount()).toBe(2);
  });

  it("falls back to signing each request when the API has no sessions", async () => {
    const wallet = Wallet.createRandom();
    const s = server({ sessionStatus: 403 });
    const client = mk(wallet, "http://four.test", s.fetchFn as never);
    await client.listDeals();
    const data = s.calls.find((c) => c.url.includes("/api/deals"))!;
    expect(data.headers["x-wallet-signature"]).toBeTruthy();
  });

  it("never uses a session when an API key is set", async () => {
    const wallet = Wallet.createRandom();
    const s = server();
    await new ChartaClient({ baseUrl: "http://five.test", apiKey: "k", signer: wallet, fetchFn: s.fetchFn as never }).listDeals();
    expect(s.calls.some((c) => c.url.endsWith("/api/auth/session"))).toBe(false);
  });
});
