import { describe, it, expect } from "vitest";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { buildApp } from "../src/app.js";
import { ChainSyncService } from "../src/services/chainSyncService.js";
import { testDbConfig } from "./helpers/db.js";

const DEAL = "0x" + "ab".repeat(32);
const hex32 = (n: number) => "0x" + n.toString(16).padStart(64, "0");

function note(blockNumber: number, n: number) {
  return {
    dealIdBytes32: DEAL,
    legIndex: 0,
    commitment: hex32(0x1000 + n),
    encryptedNote: "0x" + n.toString(16).padStart(8, "0"),
    txHash: hex32(0x2000 + n),
    blockNumber,
  };
}

function batch(fromBlock: number, toBlock: number, encryptedNotes: ReturnType<typeof note>[]) {
  return {
    fromBlock,
    toBlock,
    toBlockHash: hex32(0x3000 + toBlock),
    dealFunded: [],
    transferApproved: [],
    noteSpent: [],
    dealRefunded: [],
    encryptedNotes,
  };
}

type App = Awaited<ReturnType<typeof buildApp>>;

async function setup() {
  const db: DbClient = await createDbClient(await testDbConfig());
  await runMigrations(db);
  const app = await buildApp({ db, apiKeys: {}, rateLimitMax: 10_000 });
  return { db, app, sync: new ChainSyncService(db) };
}

async function close(db: DbClient, app: App) {
  await app.close();
  await db.close();
}

function get(app: App, query: string) {
  return app.inject({ method: "GET", url: "/v1/chain/encrypted-notes" + query });
}

describe("GET /v1/chain/encrypted-notes", () => {
  it("returns notes in block order with the index bounds", async () => {
    const { db, app, sync } = await setup();
    try {
      await sync.applyEventBatch(batch(10, 40, [note(30, 1), note(10, 2), note(20, 3)]));
      const res = await get(app, "?fromBlock=0");
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.notes.map((n: { blockNumber: number }) => n.blockNumber)).toEqual([10, 20, 30]);
      expect(body.notes[0]).toEqual({
        dealId: DEAL,
        legIndex: 0,
        commitment: hex32(0x1002),
        encryptedNote: "0x00000002",
        blockNumber: 10,
        txHash: hex32(0x2002),
      });
      expect(body).toMatchObject({ indexedFrom: 10, indexedThrough: 40, hasMore: false });
    } finally {
      await close(db, app);
    }
  });

  it("answers without an API key", async () => {
    const { db, app } = await setup();
    try {
      const res = await app.inject({ method: "GET", url: "/v1/chain/encrypted-notes?fromBlock=0" });
      expect(res.statusCode).toBe(200);
    } finally {
      await close(db, app);
    }
  });

  it("rejects a missing, negative, fractional, or non-numeric fromBlock, and a limit outside 1 to 500", async () => {
    const { db, app } = await setup();
    try {
      const bad = ["", "?fromBlock=", "?fromBlock=-1", "?fromBlock=1.5", "?fromBlock=abc", "?fromBlock=0&limit=0", "?fromBlock=0&limit=501", "?fromBlock=0&limit=-2", "?fromBlock=0&limit=2.5"];
      for (const query of bad) {
        const res = await get(app, query);
        expect(res.statusCode, query).toBe(400);
      }
    } finally {
      await close(db, app);
    }
  });

  it("pages by limit and reports hasMore", async () => {
    const { db, app, sync } = await setup();
    try {
      await sync.applyEventBatch(batch(1, 60, [note(10, 1), note(20, 2), note(30, 3)]));
      const first = (await get(app, "?fromBlock=0&limit=2")).json();
      expect(first.notes.map((n: { blockNumber: number }) => n.blockNumber)).toEqual([10, 20]);
      expect(first.hasMore).toBe(true);
      const last = (await get(app, "?fromBlock=0&limit=3")).json();
      expect(last.notes).toHaveLength(3);
      expect(last.hasMore).toBe(false);
    } finally {
      await close(db, app);
    }
  });

  it("returns at most 500 notes when no limit is given", async () => {
    const { db, app, sync } = await setup();
    try {
      const many = Array.from({ length: 501 }, (_, i) => note(40, 100 + i));
      await sync.applyEventBatch(batch(1, 60, many));
      const body = (await get(app, "?fromBlock=40")).json();
      expect(body.notes).toHaveLength(500);
      expect(body.hasMore).toBe(true);
    } finally {
      await close(db, app);
    }
  });

  it("leaves out rows that have no block number", async () => {
    const { db, app, sync } = await setup();
    try {
      await sync.applyEventBatch(batch(1, 50, [note(20, 1)]));
      await db.run(
        "INSERT INTO encrypted_notes (deal_id_bytes32, leg_index, commitment, encrypted_note, tx_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [DEAL, 0, hex32(0x1999), "0xdead", hex32(0x2999), new Date().toISOString()]
      );
      const body = (await get(app, "?fromBlock=0")).json();
      expect(body.notes.map((n: { commitment: string }) => n.commitment)).toEqual([hex32(0x1001)]);
    } finally {
      await close(db, app);
    }
  });

  it("reports null bounds and no notes before the sync has written a batch", async () => {
    const { db, app } = await setup();
    try {
      const body = (await get(app, "?fromBlock=0")).json();
      expect(body).toEqual({ notes: [], indexedFrom: null, indexedThrough: 0, hasMore: false });
    } finally {
      await close(db, app);
    }
  });

  it("starts the index after the checkpoint for a database that synced before the migration", async () => {
    const { db, app, sync } = await setup();
    try {
      await sync.applyEventBatch(batch(1, 100, []));
      // Put the schema back to before migration 9, then add a row the old code stored (no block number).
      await db.run("DROP INDEX IF EXISTS idx_encrypted_notes_block");
      await db.run("ALTER TABLE encrypted_notes DROP COLUMN block_number");
      await db.run("DROP TABLE note_index_state");
      await db.run("DELETE FROM schema_migrations WHERE version = 9");
      await db.run(
        "INSERT INTO encrypted_notes (deal_id_bytes32, leg_index, commitment, encrypted_note, tx_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [DEAL, 0, hex32(0x1999), "0xdead", hex32(0x2999), new Date().toISOString()]
      );
      await runMigrations(db);
      await sync.applyEventBatch(batch(101, 120, [note(110, 1)]));
      const body = (await get(app, "?fromBlock=0")).json();
      expect(body.indexedFrom).toBe(101);
      expect(body.indexedThrough).toBe(120);
      expect(body.notes.map((n: { commitment: string }) => n.commitment)).toEqual([hex32(0x1001)]);
    } finally {
      await close(db, app);
    }
  });
});
