import { describe, it, expect } from "vitest";
import { createDbClient } from "../src/db/client.js";

function timeout(ms: number): Promise<"TIMED_OUT"> {
  return new Promise((resolve) => setTimeout(() => resolve("TIMED_OUT"), ms));
}

describe("SQLite root client inside a transaction callback (finding robustness)", () => {
  it("completes a root-client read inside a transaction callback instead of deadlocking", async () => {
    const db = await createDbClient({ dbPath: ":memory:" });
    try {
      const result = await Promise.race([
        db.transaction(async () => {
          const row = await db.get<{ one: number }>("SELECT 1 AS one");
          return row?.one;
        }),
        timeout(2000),
      ]);
      expect(result).toBe(1);
    } finally {
      await db.close();
    }
  });

  it("routes a root-client write inside the callback through the same transaction", async () => {
    const db = await createDbClient({ dbPath: ":memory:" });
    try {
      await db.run("CREATE TABLE t (x INTEGER)");
      await expect(
        db.transaction(async () => {
          await db.run("INSERT INTO t (x) VALUES (1)");
          throw new Error("force rollback");
        })
      ).rejects.toThrow("force rollback");
      const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM t");
      expect(Number(row?.n)).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("supports a root-client nested transaction inside a callback as a savepoint", async () => {
    const db = await createDbClient({ dbPath: ":memory:" });
    try {
      await db.run("CREATE TABLE t (x INTEGER)");
      await Promise.race([
        db.transaction(async () => {
          await db.transaction(async () => {
            await db.run("INSERT INTO t (x) VALUES (2)");
          });
        }),
        timeout(2000),
      ]);
      const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM t");
      expect(Number(row?.n)).toBe(1);
    } finally {
      await db.close();
    }
  });
});
