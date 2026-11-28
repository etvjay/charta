import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { ApiKeyService, hashApiKey } from "../src/auth/apiKeyService.js";
import { RateLimiter, rateLimitBucketKey } from "../src/middleware/rateLimiter.js";
import { WebhookService, type WebhookEventType, type WebhookTransport, type WebhookTransportRequest } from "../src/services/webhookService.js";
import type { HostResolver } from "../src/net/webhookTarget.js";
import { isPublicIpAddress } from "../src/net/publicIp.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

const K1 = "qie_live_boot_redteam_one";
const K2 = "qie_live_boot_redteam_two";
const ORG_KEYS_PATH = "/api/orgs/keys";

async function listKeys(app: Awaited<ReturnType<typeof buildApp>>, wallet: Wallet, apiKey: string) {
  const headers = await signAuthHeaders(wallet, apiKey, "GET", ORG_KEYS_PATH);
  return app.inject({ method: "GET", url: ORG_KEYS_PATH, headers });
}

describe("T-1 bootstrap keys follow the configuration (B-002)", () => {
  it("returns 401 for a bootstrap key removed from config, on the same database", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const wallet = Wallet.createRandom();
    const identity = { actorAddress: wallet.address, qieId: "buyer.qie" };
    const first = await buildApp({ db, apiKeys: { [K1]: identity, [K2]: identity }, rateLimitMax: 10_000 });
    expect((await listKeys(first, wallet, K1)).statusCode).toBe(200);

    const second = await buildApp({ db, apiKeys: { [K2]: identity }, rateLimitMax: 10_000 });
    expect((await listKeys(second, wallet, K1)).statusCode).toBe(401);
    expect((await listKeys(second, wallet, K2)).statusCode).toBe(200);
    await db.close();
  });

  it("keeps a bootstrap key revoked in the database after a restart with the same config", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const wallet = Wallet.createRandom();
    const identity = { actorAddress: wallet.address, qieId: "buyer.qie" };
    await buildApp({ db, apiKeys: { [K1]: identity }, rateLimitMax: 10_000 });
    await db.run("UPDATE api_keys SET revoked = 1 WHERE key_hash = ?", [hashApiKey(K1)]);

    const restarted = await buildApp({ db, apiKeys: { [K1]: identity }, rateLimitMax: 10_000 });
    expect((await listKeys(restarted, wallet, K1)).statusCode).toBe(401);
    await db.close();
  });

  it("revokes every boot row when the config is empty, and never touches issued keys", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    const wallet = Wallet.createRandom();
    const identity = { actorAddress: wallet.address, qieId: "buyer.qie" };
    await buildApp({ db, apiKeys: { [K1]: identity }, rateLimitMax: 10_000 });
    const issued = await new ApiKeyService(db).issueKey(wallet.address, "buyer.qie", "ORG_ADMIN");

    const empty = await buildApp({ db, apiKeys: {}, rateLimitMax: 10_000 });
    expect((await listKeys(empty, wallet, K1)).statusCode).toBe(401);
    expect((await listKeys(empty, wallet, issued.rawApiKey)).statusCode).toBe(200);
    await db.close();
  });
});

function webhookSetup() {
  const answers: Record<string, string[]> = { "erp.example.com": ["93.184.216.34"] };
  const resolver: HostResolver = async (hostname) => {
    const addrs = answers[hostname];
    if (!addrs) throw new Error("ENOTFOUND " + hostname);
    return addrs.map((address) => ({ address, family: 4 as const }));
  };
  const requests: WebhookTransportRequest[] = [];
  const transport: WebhookTransport = async (req) => {
    requests.push(req);
    return { status: 200 };
  };
  return { resolver, transport, requests };
}

const OWNER = "0x1111111111111111111111111111111111111111";
const HOOK = "https://erp.example.com/hook";

describe("T-2 webhook events are validated and stored rows are parsed safely (B-004)", () => {
  it.each([
    ["an object", {}],
    ["an unknown event", ["bogus"]],
    ["a duplicate event", ["deal.funded", "deal.funded"]],
    ["a non-array string", "deal.funded"],
  ])("rejects %s with statusCode 400", async (_label, events) => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    await runMigrations(db);
    const { resolver, transport } = webhookSetup();
    const svc = new WebhookService(db, { transport, resolver, encryptionKey: Buffer.alloc(32, 0x42) });
    await expect(svc.registerWebhook(OWNER, HOOK, events as unknown as WebhookEventType[])).rejects.toMatchObject({
      statusCode: 400,
    });
    const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM webhooks");
    expect(Number(row?.n ?? 0)).toBe(0);
    await db.close();
  });

  it("does not throw from dispatchEvent when one stored events_json is corrupt, and still delivers to the valid row", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    await runMigrations(db);
    const { resolver, transport, requests } = webhookSetup();
    const svc = new WebhookService(db, { transport, resolver, encryptionKey: Buffer.alloc(32, 0x42) });
    await svc.registerWebhook(OWNER, HOOK, ["deal.funded"]);
    await db.run(
      `INSERT INTO webhooks (webhook_id, owner_address, url, secret, events_json, active, created_at)
       VALUES ('wh_corrupt01', ?, ?, 'whsec_unused', '{not json', 1, ?)`,
      [OWNER, HOOK, new Date().toISOString()]
    );
    const result = await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(requests).toHaveLength(1);
    await db.close();
  });
});

describe("T-3 unhandled errors do not reveal internals (B-005)", () => {
  it("returns a generic 500 body with no message, stack, or path for an unexpected error", async () => {
    const app = await buildApp({ ...(await testDbConfig()), apiKeys: {} });
    app.get("/api/__redteam_boom", async () => {
      throw new Error("SECRET internal detail /home/x");
    });
    const res = await app.inject({ method: "GET", url: "/api/__redteam_boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Internal server error" });
    expect(res.body).not.toContain("SECRET");
    expect(res.body).not.toContain("/home/x");
    await app.close();
  });

  it("passes a client error status and its safe message through", async () => {
    const app = await buildApp({ ...(await testDbConfig()), apiKeys: {} });
    app.get("/api/__redteam_422", async () => {
      throw Object.assign(new Error("Unprocessable thing"), { statusCode: 422 });
    });
    const res = await app.inject({ method: "GET", url: "/api/__redteam_422" });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "Unprocessable thing" });
    await app.close();
  });

  it("passes a 503 status and its message through", async () => {
    const app = await buildApp({ ...(await testDbConfig()), apiKeys: {} });
    app.get("/api/__redteam_503", async () => {
      throw Object.assign(new Error("Service down for maintenance"), { statusCode: 503 });
    });
    const res = await app.inject({ method: "GET", url: "/api/__redteam_503" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Service down for maintenance" });
    await app.close();
  });
});

describe("T-4 trust proxy is an allowlist of proxy addresses (A1)", () => {
  it("takes the entry the trusted proxy appended, not the client-supplied leftmost entry", async () => {
    const app = await buildApp({ ...(await testDbConfig()), apiKeys: {}, trustProxy: ["127.0.0.1"] });
    app.get("/api/__redteam_ip", async (req) => ({ ip: req.ip }));
    // The socket peer 127.0.0.1 is on the allowlist, so it is the proxy. It appended the address it saw (1.2.3.4).
    // The leftmost value is client-controlled and is never used.
    const res = await app.inject({
      method: "GET",
      url: "/api/__redteam_ip",
      headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" },
    });
    expect(res.json().ip).toBe("1.2.3.4");
    await app.close();
  });
});

describe("T-5 IPv6 rate-limit buckets are per /64 (B-006c)", () => {
  it("maps IPv6 keys to their /64 prefix and leaves other keys unchanged", () => {
    expect(rateLimitBucketKey("ip:2001:db8:1:2::1")).toBe("ip:2001:db8:1:2::/64");
    expect(rateLimitBucketKey("ip:2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("ip:2001:db8:1:2::/64");
    expect(rateLimitBucketKey("ip:2001:DB8:1:2::1")).toBe("ip:2001:db8:1:2::/64");
    expect(rateLimitBucketKey("ip:2001:db8::1")).toBe("ip:2001:db8:0:0::/64");
    expect(rateLimitBucketKey("ip:::ffff:198.51.100.7")).toBe("ip:198.51.100.7");
    expect(rateLimitBucketKey("ip:203.0.113.7")).toBe("ip:203.0.113.7");
    expect(rateLimitBucketKey("key:qie_live_abc")).toBe("key:qie_live_abc");
  });

  it("shares one bucket for two addresses in the same /64 and separates different /64s", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    await runMigrations(db);
    const rl = new RateLimiter(db, 1, 60_000);
    expect((await rl.consume("ip:2001:db8:1:2::1")).allowed).toBe(true);
    expect((await rl.consume("ip:2001:db8:1:2:abcd:0:0:2")).allowed).toBe(false);
    expect((await rl.consume("ip:2001:db8:1:3::1")).allowed).toBe(true);
    await db.close();
  });

  it("keeps IPv4 buckets per address", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    await runMigrations(db);
    const rl = new RateLimiter(db, 1, 60_000);
    expect((await rl.consume("ip:203.0.113.7")).allowed).toBe(true);
    expect((await rl.consume("ip:203.0.113.8")).allowed).toBe(true);
    await db.close();
  });
});

describe("T-6 GET and HEAD carry no body (B-007)", () => {
  it("rejects a signed GET that carries a non-empty body with 400", async () => {
    const wallet = Wallet.createRandom();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [K1]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
      rateLimitMax: 10_000,
    });
    const headers = await signAuthHeaders(wallet, K1, "GET", ORG_KEYS_PATH);
    const res = await app.inject({ method: "GET", url: ORG_KEYS_PATH, headers, payload: '{"smuggled":true}' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Request body not allowed on GET or HEAD" });
    await app.close();
  });
});

describe("T-8 3fff::/20 is documentation space (B-008)", () => {
  it("treats 3fff::/20 as not public and keeps 3fff:1000::/20-adjacent space public", () => {
    expect(isPublicIpAddress("3fff::1")).toBe(false);
    expect(isPublicIpAddress("3fff:0fff:ffff::1")).toBe(false);
    expect(isPublicIpAddress("3fff:1000::1")).toBe(true);
  });

  it("rejects a webhook target at 3fff::/20", async () => {
    const db: DbClient = await createDbClient({ dbPath: ":memory:" });
    await runMigrations(db);
    const { resolver, transport } = webhookSetup();
    const svc = new WebhookService(db, { transport, resolver, encryptionKey: Buffer.alloc(32, 0x42) });
    await expect(svc.registerWebhook(OWNER, "https://[3fff::1]/hook", ["deal.funded"])).rejects.toMatchObject({
      statusCode: 400,
    });
    await db.close();
  });
});
