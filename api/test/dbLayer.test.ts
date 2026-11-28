import { describe, it, expect } from "vitest";
import { buildApp } from "../src/app.js";
import { createDbClient, toPgPlaceholders, type DbClient } from "../src/db/client.js";
import { MIGRATIONS, runMigrations } from "../src/db/migrations.js";
import { RateLimiter } from "../src/middleware/rateLimiter.js";
import { testDbConfig, TEST_DATABASE_URL } from "./helpers/db.js";

describe("toPgPlaceholders", () => {
  it("rewrites ? placeholders to numbered $n placeholders in order", () => {
    expect(toPgPlaceholders("SELECT * FROM t WHERE a = ? AND b = ? LIMIT ?")).toBe(
      "SELECT * FROM t WHERE a = $1 AND b = $2 LIMIT $3"
    );
  });
});

describe("createDbClient dialect selection", () => {
  it("selects PostgreSQL for postgres:// URLs and SQLite for dbPath, without connecting eagerly", async () => {
    const pgClient = await createDbClient({ databaseUrl: "postgres://user:pw@127.0.0.1:1/db" });
    expect(pgClient.dialect).toBe("postgres");
    await pgClient.close();

    const sqliteClient = await createDbClient({ dbPath: ":memory:" });
    expect(sqliteClient.dialect).toBe("sqlite");
    await sqliteClient.close();
  });

  it("rejects an unsupported DATABASE_URL scheme", async () => {
    await expect(createDbClient({ databaseUrl: "mysql://user:pw@127.0.0.1/db" })).rejects.toThrow(/unsupported/i);
  });
});

interface Target {
  name: string;
  open: () => Promise<DbClient>;
}

const targets: Target[] = [
  { name: "sqlite", open: () => createDbClient({ dbPath: ":memory:" }) },
];
if (TEST_DATABASE_URL) {
  targets.push({ name: "postgres", open: async () => createDbClient(await testDbConfig()) });
}

describe.each(targets)("DbClient on $name", ({ open }) => {
  it("runs run, get, and query with positional parameters", async () => {
    const db = await open();
    try {
      await db.run("CREATE TABLE kv (k TEXT PRIMARY KEY, v BIGINT NOT NULL)");
      const res = await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", 5]);
      expect(res.changes).toBe(1);
      expect(await db.get<{ v: number }>("SELECT v FROM kv WHERE k = ?", ["a"])).toEqual({ v: 5 });
      expect(await db.query<{ k: string }>("SELECT k FROM kv")).toEqual([{ k: "a" }]);
      expect(await db.get("SELECT v FROM kv WHERE k = ?", ["missing"])).toBeUndefined();
    } finally {
      await db.close();
    }
  });

  it("commits a transaction whose callback resolves", async () => {
    const db = await open();
    try {
      await db.run("CREATE TABLE kv (k TEXT PRIMARY KEY, v BIGINT NOT NULL)");
      const out = await db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["c", 1]);
        return "ok";
      });
      expect(out).toBe("ok");
      expect(await db.get<{ v: number }>("SELECT v FROM kv WHERE k = ?", ["c"])).toEqual({ v: 1 });
    } finally {
      await db.close();
    }
  });

  it("rolls back a transaction whose callback throws", async () => {
    const db = await open();
    try {
      await db.run("CREATE TABLE kv (k TEXT PRIMARY KEY, v BIGINT NOT NULL)");
      await expect(
        db.transaction(async (tx) => {
          await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["b", 2]);
          throw new Error("boom");
        })
      ).rejects.toThrow("boom");
      expect(await db.get("SELECT v FROM kv WHERE k = ?", ["b"])).toBeUndefined();
    } finally {
      await db.close();
    }
  });

  it("rolls back only the inner work of a nested transaction (savepoint)", async () => {
    const db = await open();
    try {
      await db.run("CREATE TABLE kv (k TEXT PRIMARY KEY, v BIGINT NOT NULL)");
      await db.transaction(async (tx) => {
        await tx.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["outer", 1]);
        await expect(
          tx.transaction(async (inner) => {
            await inner.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["inner", 2]);
            throw new Error("inner boom");
          })
        ).rejects.toThrow("inner boom");
      });
      expect(await db.get("SELECT v FROM kv WHERE k = ?", ["outer"])).toEqual({ v: 1 });
      expect(await db.get("SELECT v FROM kv WHERE k = ?", ["inner"])).toBeUndefined();
    } finally {
      await db.close();
    }
  });

  it("applies migrations once and is idempotent on a second run", async () => {
    const db = await open();
    try {
      const first = await runMigrations(db);
      expect(first.applied).toEqual(MIGRATIONS.map((m) => m.version));
      const second = await runMigrations(db);
      expect(second.applied).toEqual([]);
      const rows = await db.query<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations");
      expect(Number(rows[0].n)).toBe(MIGRATIONS.length);
    } finally {
      await db.close();
    }
  });

  it("shares rate limit buckets across limiter instances on the same database", async () => {
    const db = await open();
    try {
      await runMigrations(db);
      const a = new RateLimiter(db, 2, 60_000);
      const b = new RateLimiter(db, 2, 60_000);
      const now = 1_000_000;
      expect((await a.consume("ip:10.0.0.1", now)).allowed).toBe(true);
      expect((await b.consume("ip:10.0.0.1", now)).allowed).toBe(true);
      const denied = await a.consume("ip:10.0.0.1", now + 1000);
      expect(denied.allowed).toBe(false);
      expect(denied.retryAfterSec).toBe(59);
      expect((await a.consume("key_other", now)).allowed).toBe(true);
      // New window once windowMs has elapsed since the first request.
      expect((await b.consume("ip:10.0.0.1", now + 60_000)).allowed).toBe(true);
    } finally {
      await db.close();
    }
  });

  it("never admits more than maxRequests under concurrent consumes", async () => {
    const db = await open();
    try {
      await runMigrations(db);
      const limiter = new RateLimiter(db, 3, 60_000);
      const results = await Promise.all(
        Array.from({ length: 10 }, () => limiter.consume("key_race", 5_000_000))
      );
      expect(results.filter((r) => r.allowed)).toHaveLength(3);
    } finally {
      await db.close();
    }
  });
});

describe("buildApp database wiring", () => {
  it("accepts a prebuilt DbClient and serves /health", async () => {
    const db = await createDbClient({ dbPath: ":memory:" });
    const app = await buildApp({ db, apiKeys: {} });
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
