import { randomBytes } from "node:crypto";
import pg from "pg";

/**
 * Test database targets.
 *
 * Default: each buildApp / createDbClient gets an isolated in-memory SQLite database.
 * When TEST_DATABASE_URL is set (npm run test:pg), each call gets a fresh Postgres schema
 * selected through the connection's search_path, so tests stay isolated on one database.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim() || undefined;

export interface TestDbConfig {
  dbPath?: string;
  databaseUrl?: string;
}

export async function testDbConfig(): Promise<TestDbConfig> {
  if (!TEST_DATABASE_URL) {
    return { dbPath: ":memory:" };
  }
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(TEST_DATABASE_URL);
  url.searchParams.set("options", `-c search_path=${schema}`);
  return { databaseUrl: url.toString() };
}
