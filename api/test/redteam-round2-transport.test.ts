import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { ApiKeyService, hashApiKey } from "../src/auth/apiKeyService.js";
import { WebhookService, type WebhookTransport, type WebhookTransportRequest } from "../src/services/webhookService.js";
import type { HostResolver } from "../src/net/webhookTarget.js";
import { sanitizeErrorForLog } from "../src/net/logSanitize.js";
import { parseTrustProxy } from "../src/config/env.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";
import { webhookTestConfig } from "./helpers/webhookTestConfig.js";

const KEY = Buffer.alloc(32, 0x42);
const OWNER = "0x1111111111111111111111111111111111111111";
const HOOK = "https://erp.example.com/hook";
const PUBLIC_ANSWER = [{ address: "93.184.216.34", family: 4 as const }];

async function service(resolver: HostResolver, transport?: WebhookTransport) {
  const db: DbClient = await createDbClient({ dbPath: ":memory:" });
  await runMigrations(db);
  const requests: WebhookTransportRequest[] = [];
  const recording: WebhookTransport = async (req) => {
    requests.push(req);
    return { status: 200 };
  };
  const svc = new WebhookService(db, { transport: transport ?? recording, resolver, encryptionKey: KEY });
  return { db, svc, requests };
}

async function countActive(db: DbClient, owner: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM webhooks WHERE LOWER(owner_address) = LOWER(?) AND active = 1",
    [owner]
  );
  return Number(row?.n ?? 0);
}

describe("A1 TRUST_PROXY allowlist applies to req.ip", () => {
  it("keeps req.ip on the socket address when no proxy is trusted, even with a spoofed X-Forwarded-For", async () => {
    const app = await buildApp({ ...(await testDbConfig()), apiKeys: {} });
    app.get("/api/__round2_ip", async (req) => ({ ip: req.ip }));
    const res = await app.inject({
      method: "GET",
      url: "/api/__round2_ip",
      headers: { "x-forwarded-for": "9.9.9.9" },
    });
    expect(res.json().ip).toBe("127.0.0.1");
    await app.close();
  });

  it("takes the client address from X-Forwarded-For when the socket peer is on the allowlist", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      trustProxy: parseTrustProxy("127.0.0.1"),
    });
    app.get("/api/__round2_ip", async (req) => ({ ip: req.ip }));
    const res = await app.inject({
      method: "GET",
      url: "/api/__round2_ip",
      headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" },
    });
    expect(res.json().ip).toBe("1.2.3.4");
    await app.close();
  });

  it("accepts a CIDR entry that contains the socket peer", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      trustProxy: parseTrustProxy("127.0.0.0/8"),
    });
    app.get("/api/__round2_ip", async (req) => ({ ip: req.ip }));
    const res = await app.inject({
      method: "GET",
      url: "/api/__round2_ip",
      headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" },
    });
    expect(res.json().ip).toBe("1.2.3.4");
    await app.close();
  });

  it("ignores X-Forwarded-For when the socket peer is not on the allowlist", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      trustProxy: parseTrustProxy("10.0.0.0/8"),
    });
    app.get("/api/__round2_ip", async (req) => ({ ip: req.ip }));
    const res = await app.inject({
      method: "GET",
      url: "/api/__round2_ip",
      headers: { "x-forwarded-for": "9.9.9.9" },
    });
    expect(res.json().ip).toBe("127.0.0.1");
    await app.close();
  });
});

describe("A2 bootstrap keys keep their actor and QIE ID binding", () => {
  const K = "qie_live_round2_binding_001";

  it("refuses to start when a configured key is rebound to another actor", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const a = Wallet.createRandom();
    const b = Wallet.createRandom();
    await buildApp({ db, apiKeys: { [K]: { actorAddress: a.address, qieId: "buyer.qie" } }, rateLimitMax: 10_000 });
    const err = await buildApp({ db, apiKeys: { [K]: { actorAddress: b.address, qieId: "buyer.qie" } } }).then(
      () => null,
      (e: Error) => e
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/revoke/i);
    expect(err.message).toContain("boot_" + hashApiKey(K).slice(0, 12));
    expect(err.message).not.toContain(K);
    expect(err.message).not.toContain(a.address);
    expect(err.message).not.toContain(b.address);
    await db.close();
  });

  it("refuses to start when a configured key is rebound to another QIE ID", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const a = Wallet.createRandom();
    await buildApp({ db, apiKeys: { [K]: { actorAddress: a.address, qieId: "buyer.qie" } }, rateLimitMax: 10_000 });
    await expect(
      buildApp({ db, apiKeys: { [K]: { actorAddress: a.address, qieId: "other.qie" } } })
    ).rejects.toThrow(/revoke/i);
    await db.close();
  });

  it("starts normally when the same key keeps the same binding", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const a = Wallet.createRandom();
    const identity = { actorAddress: a.address, qieId: "buyer.qie" };
    await buildApp({ db, apiKeys: { [K]: identity }, rateLimitMax: 10_000 });
    await expect(buildApp({ db, apiKeys: { [K]: identity }, rateLimitMax: 10_000 })).resolves.toBeDefined();
    await db.close();
  });

  it("still revokes a key that is removed from config", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const a = Wallet.createRandom();
    const identity = { actorAddress: a.address, qieId: "buyer.qie" };
    await buildApp({ db, apiKeys: { [K]: identity }, rateLimitMax: 10_000 });
    await buildApp({ db, apiKeys: {}, rateLimitMax: 10_000 });
    const row = await db.get<{ revoked: number }>("SELECT revoked FROM api_keys WHERE key_hash = ?", [hashApiKey(K)]);
    expect(Number(row?.revoked)).toBe(1);
    await new ApiKeyService(db).bootstrapKeys({ [K]: identity });
    await db.close();
  });
});

describe("A3 webhook registration cap and DNS timeout", () => {
  const resolver: HostResolver = async () => PUBLIC_ANSWER;

  it("accepts 10 active registrations and refuses the 11th with 409", async () => {
    const { svc, db } = await service(resolver);
    for (let i = 1; i <= 10; i++) {
      await svc.registerWebhook(OWNER, `https://erp.example.com/hook${i}`, ["deal.funded"]);
    }
    await expect(svc.registerWebhook(OWNER, "https://erp.example.com/hook11", ["deal.funded"])).rejects.toMatchObject({
      statusCode: 409,
      message: "Webhook limit reached",
    });
    expect(await countActive(db, OWNER)).toBe(10);
    await db.close();
  });

  it("counts only active registrations, so a revoked one frees a slot", async () => {
    const { svc, db } = await service(resolver);
    const ids: string[] = [];
    for (let i = 1; i <= 10; i++) {
      ids.push((await svc.registerWebhook(OWNER, `https://erp.example.com/hook${i}`, ["deal.funded"])).webhookId);
    }
    expect(await svc.revokeWebhook(ids[0], OWNER)).toBe(true);
    await expect(svc.registerWebhook(OWNER, "https://erp.example.com/hook11", ["deal.funded"])).resolves.toBeDefined();
    await db.close();
  });

  it("applies the cap per owner", async () => {
    const { svc, db } = await service(resolver);
    for (let i = 1; i <= 10; i++) {
      await svc.registerWebhook(OWNER, `https://erp.example.com/hook${i}`, ["deal.funded"]);
    }
    await expect(
      svc.registerWebhook("0x2222222222222222222222222222222222222222", HOOK, ["deal.funded"])
    ).resolves.toBeDefined();
    await db.close();
  });

  it("returns 409 over HTTP for the 11th registration", async () => {
    const wallet = Wallet.createRandom();
    const apiKey = "qie_live_round2_cap_001";
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [apiKey]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
      rateLimitMax: 10_000,
      ...webhookTestConfig(),
    });
    let last = 0;
    for (let i = 1; i <= 11; i++) {
      const body = { url: `https://erp.example.com/hook${i}`, events: ["deal.funded"] };
      const headers = await signAuthHeaders(wallet, apiKey, "POST", "/api/webhooks", body);
      const res = await app.inject({ method: "POST", url: "/api/webhooks", headers, payload: body });
      last = res.statusCode;
      if (i <= 10) expect(res.statusCode).toBe(201);
    }
    expect(last).toBe(409);
    await app.close();
  });

  it("fails a delivery within about 3 seconds when DNS never answers", async () => {
    let hang = false;
    const hangingResolver: HostResolver = (hostname) =>
      hang ? new Promise<never>(() => {}) : resolver(hostname);
    const { svc, db, requests } = await service(hangingResolver);
    await svc.registerWebhook(OWNER, HOOK, ["deal.funded"]);
    hang = true;
    const started = Date.now();
    const result = await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    const elapsed = Date.now() - started;
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(requests).toHaveLength(0);
    expect(elapsed).toBeLessThan(4500);
    await db.close();
  }, 15_000);

  it("refuses registration with 400 when DNS never answers", async () => {
    const { svc, db } = await service(() => new Promise<never>(() => {}));
    const started = Date.now();
    await expect(svc.registerWebhook(OWNER, HOOK, ["deal.funded"])).rejects.toMatchObject({ statusCode: 400 });
    expect(Date.now() - started).toBeLessThan(4500);
    await db.close();
  }, 15_000);
});

describe("A6 webhook route checks authentication before the encryption key", () => {
  const apiKey = "qie_live_round2_webhook_order_001";
  const body = { url: "https://erp.example.com/hook", events: ["deal.funded"] };

  it("returns 401 to an unauthenticated POST when the encryption key is missing", async () => {
    const wallet = Wallet.createRandom();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [apiKey]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    });
    const res = await app.inject({ method: "POST", url: "/api/webhooks", payload: body });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns 401 to an unauthenticated POST when the encryption key is set", async () => {
    const wallet = Wallet.createRandom();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [apiKey]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
      ...webhookTestConfig(),
    });
    const res = await app.inject({ method: "POST", url: "/api/webhooks", payload: body });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns 503 to an authenticated POST when the encryption key is missing", async () => {
    const wallet = Wallet.createRandom();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [apiKey]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    });
    const headers = await signAuthHeaders(wallet, apiKey, "POST", "/api/webhooks", body);
    const res = await app.inject({ method: "POST", url: "/api/webhooks", headers, payload: body });
    expect(res.statusCode).toBe(503);
    await app.close();
  });
});

describe("A7 sanitizeErrorForLog", () => {
  it("replaces an RPC URL that carries a token and keeps the error name", () => {
    const err = new Error("request to https://rpc.example.com/v2/SECRETTOKEN123?apikey=ABC failed (timeout)");
    const out = sanitizeErrorForLog(err);
    expect(out.startsWith("Error: ")).toBe(true);
    expect(out).toContain("[url]");
    expect(out).not.toContain("SECRETTOKEN123");
    expect(out).not.toContain("apikey");
    expect(out).not.toContain("https://");
  });

  it("replaces http URLs case-insensitively", () => {
    const out = sanitizeErrorForLog(new Error("failed HTTP://user:pw@node.example.com/rpc"));
    expect(out).not.toContain("pw@");
    expect(out).toContain("[url]");
  });

  it("never includes a stack trace", () => {
    const out = sanitizeErrorForLog(new TypeError("bad input"));
    expect(out).toBe("TypeError: bad input");
    expect(out).not.toContain("\n");
    expect(out).not.toContain(" at ");
  });

  it("truncates the result to 300 characters", () => {
    const out = sanitizeErrorForLog(new Error("x".repeat(1000)));
    expect(out.length).toBe(300);
  });

  it("returns a fixed description for a non-Error value and never the raw object", () => {
    const out = sanitizeErrorForLog({ url: "https://rpc.example.com/SECRETOBJ", message: "SECRETOBJ" });
    expect(out).not.toContain("SECRETOBJ");
    expect(out).not.toContain("https://");
  });
});
