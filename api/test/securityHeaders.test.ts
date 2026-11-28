import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";

const ALLOWED = "https://portal.charta.example";
const FOREIGN = "https://evil.example";
const KEY = "qie_live_headers_test_001";

async function appWith(extra: Record<string, unknown> = {}, rateLimitMax?: number) {
  const wallet = Wallet.createRandom();
  return buildApp({
    ...(await testDbConfig()),
    apiKeys: { [KEY]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    rateLimitMax,
    ...extra,
  } as Parameters<typeof buildApp>[0]);
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
};

describe("CORS allowlist", () => {
  it("returns Access-Control-Allow-Origin for an allowed origin", async () => {
    const app = await appWith({ corsAllowedOrigins: [ALLOWED] });
    const res = await app.inject({ method: "GET", url: "/health", headers: { origin: ALLOWED } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED);
  });

  it("sends no cross-origin CORS header to a foreign origin", async () => {
    const app = await appWith({ corsAllowedOrigins: [ALLOWED] });
    const res = await app.inject({ method: "GET", url: "/health", headers: { origin: FOREIGN } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("sends no CORS headers at all when the allowlist is unset", async () => {
    const app = await appWith();
    const res = await app.inject({ method: "GET", url: "/health", headers: { origin: ALLOWED } });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers preflight for an allowed origin only", async () => {
    const app = await appWith({ corsAllowedOrigins: [ALLOWED] });
    const ok = await app.inject({
      method: "OPTIONS",
      url: "/api/deals",
      headers: {
        origin: ALLOWED,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,x-api-key",
      },
    });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe(ALLOWED);
    expect(String(ok.headers["access-control-allow-methods"])).toContain("POST");

    const foreign = await app.inject({
      method: "OPTIONS",
      url: "/api/deals",
      headers: { origin: FOREIGN, "access-control-request-method": "POST" },
    });
    expect(foreign.statusCode).not.toBe(204);
    expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
    expect(foreign.headers["access-control-allow-methods"]).toBeUndefined();
  });
});

describe("security headers", () => {
  it("sets the hardening headers on successful responses", async () => {
    const app = await appWith();
    const res = await app.inject({ method: "GET", url: "/health" });
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers[name], name).toBe(value);
    }
    expect(String(res.headers["content-security-policy"])).toContain("default-src 'none'");
  });

  it("sets the hardening headers on 404 and 401 responses too", async () => {
    const app = await appWith();
    const notFound = await app.inject({ method: "GET", url: "/no-such-route" });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers["x-content-type-options"]).toBe("nosniff");
    expect(notFound.headers["content-security-policy"]).toBeDefined();

    const unauth = await app.inject({ method: "GET", url: "/api/orgs/keys" });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers["x-frame-options"]).toBe("DENY");
    expect(unauth.headers["cache-control"]).toBe("no-store");
  });
});

describe("trust proxy", () => {
  it("ignores X-Forwarded-For by default (rate-limit key stays on the socket address)", async () => {
    const app = await appWith({}, 1);
    const first = await app.inject({
      method: "GET",
      url: "/api/orgs/keys",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    expect(first.statusCode).toBe(401);
    const second = await app.inject({
      method: "GET",
      url: "/api/orgs/keys",
      headers: { "x-forwarded-for": "198.51.100.20" },
    });
    expect(second.statusCode).toBe(429);
  });

  it("honors X-Forwarded-For when the socket peer is on the trusted proxy allowlist", async () => {
    const app = await appWith({ trustProxy: ["127.0.0.1"] }, 1);
    const first = await app.inject({
      method: "GET",
      url: "/api/orgs/keys",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    expect(first.statusCode).toBe(401);
    const second = await app.inject({
      method: "GET",
      url: "/api/orgs/keys",
      headers: { "x-forwarded-for": "198.51.100.20" },
    });
    expect(second.statusCode).toBe(401);
  });
});
