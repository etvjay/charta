import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

async function appWith(extra: { walletOnlyAuth?: boolean; sessionTtlMs?: number } = { walletOnlyAuth: true }) {
  return buildApp({ ...(await testDbConfig()), apiKeys: {}, rateLimitMax: 10_000, ...extra });
}

async function walletHeaders(wallet: Wallet, method: string, url: string, body?: unknown) {
  const { "x-api-key": _omit, ...rest } = await signAuthHeaders(wallet, "unused", method, url, body, { readable: true });
  return rest;
}

async function startSession(app: Awaited<ReturnType<typeof appWith>>, wallet: Wallet) {
  const res = await app.inject({ method: "POST", url: "/api/auth/session", headers: await walletHeaders(wallet, "POST", "/api/auth/session", {}), payload: {} });
  return res;
}

describe("wallet session", () => {
  it("issues a token for a signed request and accepts it in place of per-request signatures", async () => {
    const app = await appWith();
    const wallet = Wallet.createRandom();
    const res = await startSession(app, wallet);
    expect(res.statusCode).toBe(200);
    const { token, expiresAt } = res.json();
    expect(typeof token).toBe("string");
    expect(expiresAt).toBeGreaterThan(Date.now());

    const list = await app.inject({ method: "GET", url: "/api/deals", headers: { "x-session-token": token } });
    expect(list.statusCode).toBe(200);
    const again = await app.inject({ method: "GET", url: "/api/deals", headers: { "x-session-token": token } });
    expect(again.statusCode).toBe(200);
  });

  it("rejects a tampered token", async () => {
    const app = await appWith();
    const { token } = (await startSession(app, Wallet.createRandom())).json();
    const bad = token.slice(0, -2) + (token.endsWith("aa") ? "bb" : "aa");
    const res = await app.inject({ method: "GET", url: "/api/deals", headers: { "x-session-token": bad } });
    expect(res.statusCode).toBe(401);
  });

  it("rejects an expired token", async () => {
    const app = await appWith({ walletOnlyAuth: true, sessionTtlMs: 1 });
    const { token } = (await startSession(app, Wallet.createRandom())).json();
    await new Promise((r) => setTimeout(r, 15));
    const res = await app.inject({ method: "GET", url: "/api/deals", headers: { "x-session-token": token } });
    expect(res.statusCode).toBe(401);
  });

  it("is not accepted for onboarding actions, which need a fresh signature", async () => {
    const app = await appWith();
    const { token } = (await startSession(app, Wallet.createRandom())).json();
    const res = await app.inject({ method: "GET", url: "/api/orgs/keys", headers: { "x-session-token": token } });
    expect(res.statusCode).toBe(401);
    const start = await app.inject({ method: "POST", url: "/api/auth/session", headers: { "x-session-token": token }, payload: {} });
    expect(start.statusCode).toBe(401);
  });

  it("does not exist when wallet-only login is off", async () => {
    const app = await appWith({});
    const res = await startSession(app, Wallet.createRandom());
    expect(res.statusCode).toBe(403);
  });

  it("needs a real signature to start", async () => {
    const app = await appWith();
    const res = await app.inject({ method: "POST", url: "/api/auth/session", payload: {} });
    expect(res.statusCode).toBe(401);
  });
});
