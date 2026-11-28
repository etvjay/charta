import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

async function appWith(walletOnlyAuth?: boolean) {
  return buildApp({ ...(await testDbConfig()), apiKeys: {}, rateLimitMax: 10_000, walletOnlyAuth });
}

async function walletHeaders(wallet: Wallet, method: string, url: string, body?: unknown, opts: { nonce?: string } = {}) {
  const { "x-api-key": _omit, ...rest } = await signAuthHeaders(wallet, "unused", method, url, body, opts);
  return rest;
}

describe("wallet-only authentication", () => {
  it("is off by default", async () => {
    const app = await appWith();
    const res = await app.inject({ method: "GET", url: "/api/deals", headers: await walletHeaders(Wallet.createRandom(), "GET", "/api/deals") });
    expect(res.statusCode).toBe(401);
  });

  it("accepts a wallet signature without an API key when enabled", async () => {
    const app = await appWith(true);
    const res = await app.inject({ method: "GET", url: "/api/deals", headers: await walletHeaders(Wallet.createRandom(), "GET", "/api/deals") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deals: [], total: 0 });
  });

  it("rejects a signature from a different wallet than the one claimed", async () => {
    const app = await appWith(true);
    const headers = await walletHeaders(Wallet.createRandom(), "GET", "/api/deals");
    headers["x-wallet-address"] = Wallet.createRandom().address;
    const res = await app.inject({ method: "GET", url: "/api/deals", headers });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a replayed nonce", async () => {
    const app = await appWith(true);
    const wallet = Wallet.createRandom();
    const headers = await walletHeaders(wallet, "GET", "/api/deals", undefined, { nonce: "replay-nonce-0001" });
    expect((await app.inject({ method: "GET", url: "/api/deals", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/deals", headers })).statusCode).toBe(401);
  });

  it("still rejects a wrong API key instead of falling back to the wallet", async () => {
    const app = await appWith(true);
    const wallet = Wallet.createRandom();
    const headers = await signAuthHeaders(wallet, "not-a-real-key", "GET", "/api/deals");
    const res = await app.inject({ method: "GET", url: "/api/deals", headers });
    expect(res.statusCode).toBe(401);
  });

  it("gives wallet-only callers no admin powers", async () => {
    const app = await appWith(true);
    const wallet = Wallet.createRandom();
    const body = { actorAddress: wallet.address, qieId: "x.qie", role: "OPERATOR" };
    const res = await app.inject({ method: "POST", url: "/api/orgs/keys", headers: await walletHeaders(wallet, "POST", "/api/orgs/keys", body), payload: body });
    expect(res.statusCode).toBe(403);
  });
});
