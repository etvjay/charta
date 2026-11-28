import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { computeDealId, randomDealSalt } from "../src/crypto/dealId.js";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { DealService, HttpError } from "../src/services/dealService.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";
import { testDbConfig } from "./helpers/db.js";

// Fixture from contracts/test/fixtures/PlonkFixtures.sol: ORIGINATOR and DEAL_ID.
const FIXTURE_ORIGINATOR = "0x1111111111111111111111111111111111111111";
const FIXTURE_SALT = keccak256(toUtf8Bytes("PLONK-FIXTURE-SALT"));
const FIXTURE_DEAL_ID = "0x1601e2668a819f78cb5d39a701434e7c593deacb899dde380a3609636d5c8fb7";

function dealInput(dealId: string, supplier: Wallet, dealSalt?: string) {
  return {
    dealId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    ...(dealSalt !== undefined ? { dealSalt } : {}),
    legs: [
      {
        legIndex: 0,
        title: "Supply",
        actorAddress: supplier.address,
        actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "1000000",
        approvalThreshold: 1,
        approverAddresses: [supplier.address],
        terms: { po: dealId },
        redactedFieldsForActor: [],
        redactedFieldsForObserver: [],
      },
    ],
  };
}

async function openDb(): Promise<DbClient> {
  const db = await createDbClient(await testDbConfig());
  await runMigrations(db);
  return db;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return p.endsWith(".ts") ? [p] : [];
  });
}

describe("ConfidentialDealVault-compatible deal ids (SPEC A)", () => {
  it("computeDealId matches the Solidity fixture vector", () => {
    expect(computeDealId(FIXTURE_ORIGINATOR, FIXTURE_SALT)).toBe(FIXTURE_DEAL_ID);
  });

  it("randomDealSalt returns distinct 32-byte hex values", () => {
    const a = randomDealSalt();
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(randomDealSalt()).not.toBe(a);
  });

  it("binds the id to the creator: same salt, two creators, two ids", () => {
    const creatorA = "0x" + "aa".repeat(20);
    const creatorB = "0x" + "bb".repeat(20);
    expect(computeDealId(creatorA, FIXTURE_SALT)).not.toBe(computeDealId(creatorB, FIXTURE_SALT));
  });

  it("service derives dealIdBytes32 from the caller and stores and returns the salt", async () => {
    const db = await openDb();
    try {
      const svc = new DealService(db);
      const orig = Wallet.createRandom();
      const supplier = Wallet.createRandom();
      const salt = randomDealSalt();
      const res = await svc.createDeal(dealInput("DEAL-SALT-1", supplier, salt), {
        actorAddress: orig.address,
        qieId: "buyer.qie",
      });
      expect(res.statusCode).toBe(201);
      expect(res.body.dealSalt).toBe(salt);
      expect(res.body.dealIdBytes32).toBe(computeDealId(orig.address, salt));
      const rec = await svc.getDealRecord("DEAL-SALT-1");
      expect(rec.dealIdBytes32).toBe(computeDealId(orig.address, salt));
      expect(rec.dealSalt).toBe(salt);
    } finally {
      await db.close();
    }
  });

  it("generates a salt when the caller omits dealSalt", async () => {
    const db = await openDb();
    try {
      const svc = new DealService(db);
      const orig = Wallet.createRandom();
      const res = await svc.createDeal(dealInput("DEAL-NOSALT", Wallet.createRandom()), {
        actorAddress: orig.address,
        qieId: "buyer.qie",
      });
      const salt = res.body.dealSalt as string;
      expect(salt).toMatch(/^0x[0-9a-f]{64}$/);
      expect(res.body.dealIdBytes32).toBe(computeDealId(orig.address, salt));
    } finally {
      await db.close();
    }
  });

  it("two creators using the same salt get different dealIdBytes32 values", async () => {
    const db = await openDb();
    try {
      const svc = new DealService(db);
      const a = Wallet.createRandom();
      const b = Wallet.createRandom();
      const ra = await svc.createDeal(dealInput("DEAL-A", Wallet.createRandom(), FIXTURE_SALT), {
        actorAddress: a.address,
        qieId: "a.qie",
      });
      const rb = await svc.createDeal(dealInput("DEAL-B", Wallet.createRandom(), FIXTURE_SALT), {
        actorAddress: b.address,
        qieId: "b.qie",
      });
      expect(ra.body.dealIdBytes32).not.toBe(rb.body.dealIdBytes32);
    } finally {
      await db.close();
    }
  });

  it("returns 409 for a duplicate dealId", async () => {
    const db = await openDb();
    try {
      const svc = new DealService(db);
      const orig = { actorAddress: Wallet.createRandom().address, qieId: "buyer.qie" };
      await svc.createDeal(dealInput("DEAL-DUP", Wallet.createRandom(), randomDealSalt()), orig);
      await expect(
        svc.createDeal(dealInput("DEAL-DUP", Wallet.createRandom(), randomDealSalt()), orig)
      ).rejects.toMatchObject({ statusCode: 409 });
    } finally {
      await db.close();
    }
  });

  it("returns 409 for a duplicate dealIdBytes32 (same creator and salt, different dealId)", async () => {
    const db = await openDb();
    try {
      const svc = new DealService(db);
      const orig = { actorAddress: Wallet.createRandom().address, qieId: "buyer.qie" };
      await svc.createDeal(dealInput("DEAL-X1", Wallet.createRandom(), FIXTURE_SALT), orig);
      const err = await svc
        .createDeal(dealInput("DEAL-X2", Wallet.createRandom(), FIXTURE_SALT), orig)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).statusCode).toBe(409);
    } finally {
      await db.close();
    }
  });

  it("the x402 route returns dealSalt and a dealIdBytes32 derived from the payer", async () => {
    const db = await openDb();
    const payer = Wallet.createRandom();
    const app = await buildApp({
      db,
      apiKeys: {},
      x402Config: {
        payTo: "0x" + "22".repeat(20),
        asset: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new StaticX402Verifier(),
      },
    });
    try {
      const proof = Buffer.from(
        JSON.stringify({ payer: payer.address, txHash: "0x" + "cd".repeat(32), amountBaseUnits: "100000" }),
        "utf8"
      ).toString("base64");
      const res = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof },
        payload: { ...dealInput("DEAL-X402-SALT", Wallet.createRandom(), FIXTURE_SALT) },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json() as { dealSalt: string; dealIdBytes32: string };
      expect(body.dealSalt).toBe(FIXTURE_SALT);
      expect(body.dealIdBytes32).toBe(computeDealId(payer.address, FIXTURE_SALT));
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("rejects a malformed dealSalt with 400 at the schema layer", async () => {
    const db = await openDb();
    const app = await buildApp({
      db,
      apiKeys: {},
      x402Config: {
        payTo: "0x" + "22".repeat(20),
        asset: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new StaticX402Verifier(),
      },
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        payload: { ...dealInput("DEAL-BAD-SALT", Wallet.createRandom()), dealSalt: "0x1234" },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("no keccak256(toUtf8Bytes(dealId)) derivation remains in api/src", () => {
    const srcRoot = join(process.cwd(), "src");
    const offenders = sourceFiles(srcRoot).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /toUtf8Bytes\([^)]*dealId/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
