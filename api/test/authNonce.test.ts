import { describe, it, expect, vi, afterEach } from "vitest";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

const KEY = "qie_live_nonce_test_001";
const PATH = "/api/orgs/keys";
const MIN = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

async function setup(rateLimitMax = 100_000) {
  const wallet = Wallet.createRandom();
  const db: DbClient = await createDbClient(await testDbConfig());
  await runMigrations(db);
  const app = await buildApp({
    db,
    apiKeys: { [KEY]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    rateLimitMax,
  });
  return { wallet, db, app };
}

async function nonceRows(db: DbClient): Promise<Array<{ actor_address: string; created_at_ms: number }>> {
  return db.query("SELECT actor_address, created_at_ms FROM auth_nonces");
}

describe("auth nonces: expiry and bounded storage", () => {
  it("stores the signed timestamp in created_at_ms, not the insert time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2030-01-01T00:00:00Z");
    vi.setSystemTime(now);
    const { wallet, db, app } = await setup();
    const signedTs = (now - 30_000).toString();
    const headers = await signAuthHeaders(wallet, KEY, "GET", PATH, undefined, { timestamp: signedTs });
    const res = await app.inject({ method: "GET", url: PATH, headers });
    expect(res.statusCode).toBe(200);
    const rows = await nonceRows(db);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].created_at_ms)).toBe(now - 30_000);
  });

  it("rejects a replay of the same nonce inside the window", async () => {
    const { wallet, app } = await setup();
    const headers = await signAuthHeaders(wallet, KEY, "GET", PATH);
    expect((await app.inject({ method: "GET", url: PATH, headers })).statusCode).toBe(200);
    const replay = await app.inject({ method: "GET", url: PATH, headers });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error).toContain("nonce already used");
  });

  it("prunes expired rows during authentication", async () => {
    const { wallet, db, app } = await setup();
    const actor = wallet.address.toLowerCase();
    const stale = Date.now() - 10 * MIN;
    await db.run("INSERT INTO auth_nonces (actor_address, nonce, created_at_ms) VALUES (?, ?, ?)", [
      actor,
      "stale-nonce-0001",
      stale,
    ]);
    const headers = await signAuthHeaders(wallet, KEY, "GET", PATH);
    expect((await app.inject({ method: "GET", url: PATH, headers })).statusCode).toBe(200);
    const stillThere = await db.get("SELECT nonce FROM auth_nonces WHERE nonce = ?", ["stale-nonce-0001"]);
    expect(stillThere).toBeUndefined();
  });

  it("keeps the nonce table bounded across many requests spread over time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2030-01-01T00:00:00Z"));
    const { wallet, db, app } = await setup();
    for (let i = 0; i < 200; i++) {
      const headers = await signAuthHeaders(wallet, KEY, "GET", PATH);
      const res = await app.inject({ method: "GET", url: PATH, headers });
      expect(res.statusCode).toBe(200);
      vi.setSystemTime(Date.now() + 30_000);
    }
    // Window 5 min + skew 1 min at one request per 30 s keeps roughly 13 rows, never 200.
    const rows = await nonceRows(db);
    expect(rows.length).toBeLessThanOrEqual(15);
  });
});
