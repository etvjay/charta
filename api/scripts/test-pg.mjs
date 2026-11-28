// Runs the whole API test suite against a real PostgreSQL server.
//
// Usage: npm run test:pg
//   - If TEST_DATABASE_URL is already set, the suite runs against that server.
//   - Otherwise a throwaway local server is started with embedded-postgres on PG_TEST_PORT
//     (default 54329), the suite runs, and the server and its data directory are removed.
//
// The credentials below only apply to this throwaway local test cluster.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

const DB_NAME = "qie_api_test";
const USER = "qie_test";
// Random for each run, so no fixed password lives in the repository.
const PASSWORD = randomBytes(24).toString("base64url");
const PORT = Number(process.env.PG_TEST_PORT ?? 54329);

function runVitest(env) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["vitest", "run", ...process.argv.slice(2)], {
      stdio: "inherit",
      env,
      shell: process.platform === "win32",
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

async function main() {
  if (process.env.TEST_DATABASE_URL) {
    const code = await runVitest({ ...process.env });
    process.exitCode = code;
    return;
  }

  const databaseDir = await mkdtemp(join(tmpdir(), "qie-api-pg-"));
  const server = new EmbeddedPostgres({
    databaseDir,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: false,
  });

  let started = false;
  const cleanup = async () => {
    if (started) {
      started = false;
      await server.stop().catch(() => undefined);
    }
    await rm(databaseDir, { recursive: true, force: true });
  };
  process.once("SIGINT", () => {
    void cleanup().finally(() => process.exit(130));
  });

  try {
    await server.initialise();
    await server.start();
    started = true;
    await server.createDatabase(DB_NAME);
    const url = `postgres://${USER}:${PASSWORD}@127.0.0.1:${PORT}/${DB_NAME}`;
    console.log(`[test:pg] embedded PostgreSQL listening on 127.0.0.1:${PORT}`);
    process.exitCode = await runVitest({ ...process.env, TEST_DATABASE_URL: url });
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error("[test:pg] failed:", err);
  process.exitCode = 1;
});
