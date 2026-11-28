import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import type { DatabaseSync as NodeDatabaseSync, StatementSync, SQLInputValue } from "node:sqlite";
import pg from "pg";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

export type DbDialect = "sqlite" | "postgres";

/**
 * Async database handle shared by every service.
 *
 * SQL rules (both dialects):
 * - Use `?` for parameters. The Postgres adapter rewrites them to $1..$n in order.
 *   Therefore a literal `?` must never appear inside SQL string literals or comments.
 * - Booleans bind as 1/0 (INTEGER columns). undefined binds as NULL.
 * - Inside a transaction callback, prefer the `tx` argument. The SQLite root client detects the
 *   open transaction and runs such calls on the same connection, so they do not deadlock.
 */
export interface DbClient {
  readonly dialect: DbDialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  /**
   * Transaction-scoped exclusive lock on a string key (Postgres advisory lock, released at commit
   * or rollback). Must be called inside transaction(). A no-op on SQLite, where writers are already
   * serialized by the connection mutex and BEGIN IMMEDIATE.
   */
  lock(key: string): Promise<void>;
  close(): Promise<void>;
}

export interface DbClientOptions {
  /** postgres:// or postgresql:// URL. When set, Postgres is used. */
  databaseUrl?: string;
  /** SQLite file path (or ':memory:') used when databaseUrl is not set. */
  dbPath?: string;
}

export function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

/** Rewrites `?` placeholders to `$1..$n`. Assumes no `?` inside string literals. */
export function toPgPlaceholders(sql: string): string {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

let savepointSeq = 0;
const STATEMENT_CACHE_LIMIT = 256;

class SqliteClient implements DbClient {
  readonly dialect = "sqlite" as const;
  private readonly statements = new Map<string, StatementSync>();
  /**
   * Set while a transaction callback runs (root client only). Root calls made from inside that
   * callback are on the transaction's own connection and must not wait for the mutex the
   * transaction holds, which would deadlock.
   */
  private readonly txScope = new AsyncLocalStorage<true>();

  /**
   * `mutex` is set on the root client only. A transaction holds the mutex for its whole
   * duration and hands out a mutex-free `tx` client, so other requests cannot interleave
   * statements into an open transaction on the single shared connection.
   */
  constructor(
    private readonly db: NodeDatabaseSync,
    private readonly mutex: Mutex | null
  ) {}

  private locked<T>(fn: () => T): Promise<T> {
    if (this.mutex && this.txScope.getStore() === undefined) return this.mutex.run(async () => fn());
    return new Promise<T>((resolve, reject) => {
      try {
        resolve(fn());
      } catch (err) {
        reject(err);
      }
    });
  }

  private stmt(sql: string): StatementSync {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    if (this.statements.size < STATEMENT_CACHE_LIMIT) this.statements.set(sql, prepared);
    return prepared;
  }

  private bind(params: unknown[]): SQLInputValue[] {
    return params.map((p) => normalizeParam(p) as SQLInputValue);
  }

  query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.locked(() => this.stmt(sql).all(...this.bind(params)) as T[]);
  }

  get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return this.locked(() => this.stmt(sql).get(...this.bind(params)) as T | undefined);
  }

  run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    return this.locked(() => {
      const res = this.stmt(sql).run(...this.bind(params));
      return { changes: Number(res.changes) };
    });
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.mutex === null || this.txScope.getStore() !== undefined) {
      // Already inside a transaction on this connection (a tx client, or the root client called
      // from a transaction callback): use a savepoint.
      const name = `qie_sp_${++savepointSeq}`;
      this.db.exec(`SAVEPOINT ${name}`);
      try {
        const result = await fn(this);
        this.db.exec(`RELEASE ${name}`);
        return result;
      } catch (err) {
        this.db.exec(`ROLLBACK TO ${name}`);
        this.db.exec(`RELEASE ${name}`);
        throw err;
      }
    }
    return this.mutex.run(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      const tx = new SqliteClient(this.db, null);
      let result: T;
      try {
        result = await this.txScope.run(true, () => fn(tx));
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // Transaction already ended (e.g. failed COMMIT auto-rolled back).
        }
        throw err;
      }
      return result;
    });
  }

  async lock(_key: string): Promise<void> {
    // Writers are serialized by the connection mutex and BEGIN IMMEDIATE.
  }

  close(): Promise<void> {
    if (!this.mutex) return Promise.resolve();
    return this.mutex.run(async () => {
      this.statements.clear();
      this.db.close();
    });
  }
}

interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

class PostgresClient implements DbClient {
  readonly dialect = "postgres" as const;

  /**
   * `pool` is always the root pool. `conn` is the pool itself, or a dedicated
   * connection while inside a transaction.
   */
  constructor(
    private readonly pool: pg.Pool,
    private readonly conn: PgQueryable,
    private readonly inTransaction: boolean
  ) {}

  private async exec(sql: string, params: unknown[]) {
    return this.conn.query(
      toPgPlaceholders(sql),
      params.map((p) => normalizeParam(p))
    );
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.exec(sql, params);
    return res.rows as T[];
  }

  async get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const res = await this.exec(sql, params);
    return res.rows[0] as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = await this.exec(sql, params);
    return { changes: res.rowCount ?? 0 };
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      const name = `qie_sp_${++savepointSeq}`;
      await this.conn.query(`SAVEPOINT ${name}`);
      try {
        const result = await fn(this);
        await this.conn.query(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (err) {
        await this.conn.query(`ROLLBACK TO SAVEPOINT ${name}`);
        await this.conn.query(`RELEASE SAVEPOINT ${name}`);
        throw err;
      }
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tx = new PostgresClient(this.pool, client as unknown as PgQueryable, true);
      let result: T;
      try {
        result = await fn(tx);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      }
      return result;
    } finally {
      client.release();
    }
  }

  async lock(key: string): Promise<void> {
    if (!this.inTransaction) {
      throw new Error("lock() must be called inside transaction()");
    }
    await this.conn.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
  }

  async close(): Promise<void> {
    if (!this.inTransaction) await this.pool.end();
  }
}

export function createSqliteClient(dbPath: string): DbClient {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return new SqliteClient(db, new Mutex());
}

export function createPostgresClient(connectionString: string): DbClient {
  const pool = new pg.Pool({
    connectionString,
    types: {
      // BIGINT (int8) values come back as numbers, matching SQLite. Timestamps and counters fit safely.
      getTypeParser: (oid: number, format?: "text" | "binary") =>
        oid === 20 ? (value: string) => Number(value) : pg.types.getTypeParser(oid, format),
    } as pg.CustomTypesConfig,
  });
  pool.on("error", (err) => {
    console.error("Postgres pool error:", err);
  });
  return new PostgresClient(pool, pool as unknown as PgQueryable, false);
}

/**
 * Opens the database selected by configuration. A postgres:// or postgresql:// URL selects
 * Postgres; otherwise SQLite is opened at dbPath (':memory:' is allowed for tests).
 */
export async function createDbClient(options: DbClientOptions): Promise<DbClient> {
  const url = options.databaseUrl?.trim();
  if (url) {
    if (!/^postgres(ql)?:\/\//i.test(url)) {
      throw new Error("Unsupported DATABASE_URL scheme: expected postgres:// or postgresql://");
    }
    return createPostgresClient(url);
  }
  if (options.dbPath === undefined) {
    throw new Error("createDbClient requires either databaseUrl or dbPath");
  }
  return createSqliteClient(options.dbPath);
}
