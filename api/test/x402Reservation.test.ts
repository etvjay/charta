import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";
import { testDbConfig } from "./helpers/db.js";

const PAY_TO = "0x" + "22".repeat(20);
const ASSET = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";

function leg(supplier: Wallet) {
  return {
    legIndex: 0,
    title: "Supply",
    actorAddress: supplier.address,
    actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
    observerAddresses: [],
    amountBaseUnits: "1000000",
    approvalThreshold: 1,
    approverAddresses: [supplier.address],
    terms: { po: "PO-X402" },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
  };
}

function body(dealId: string, supplier: Wallet) {
  return {
    dealId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    legs: [leg(supplier)],
  };
}

function proof(payer: string, txHash: string) {
  return Buffer.from(
    JSON.stringify({ payer, txHash, amountBaseUnits: "100000" }),
    "utf8"
  ).toString("base64");
}

async function setup() {
  const db: DbClient = await createDbClient(await testDbConfig());
  const app = await buildApp({
    db,
    apiKeys: {},
    x402Config: {
      payTo: PAY_TO,
      asset: ASSET,
      network: "qie-1983",
      priceBaseUnits: "100000",
      verifier: new StaticX402Verifier(),
    },
  });
  return { db, app };
}

async function reservationStatus(db: DbClient, txHash: string): Promise<string | undefined> {
  const row = await db.get<{ status: string }>(
    "SELECT status FROM x402_payment_reservations WHERE payment_ref = ?",
    [txHash]
  );
  return row?.status;
}

describe("x402 payment reservation (finding 12)", () => {
  it("still answers 402 with requirements when no payment header is sent", async () => {
    const { db, app } = await setup();
    try {
      const res = await app.inject({ method: "POST", url: "/api/x402/deals", payload: body("DEAL-402", Wallet.createRandom()) });
      expect(res.statusCode).toBe(402);
      expect(res.headers["payment-required"]).toBeTruthy();
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("leaves a payment reusable after createDeal fails (RELEASED, then used successfully)", async () => {
    const { db, app } = await setup();
    try {
      const payer = Wallet.createRandom();
      const supplier = Wallet.createRandom();
      const txHash = "0x" + "c1".repeat(32);
      const bad = body("DEAL-FAIL-1", supplier);
      bad.legs.push({ ...leg(supplier), title: "Duplicate legIndex" }); // createDeal rejects duplicate legIndex (400)
      const failed = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, txHash) },
        payload: bad,
      });
      expect(failed.statusCode).toBe(400);
      expect(await reservationStatus(db, txHash)).toBe("RELEASED");

      const ok = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, txHash) },
        payload: body("DEAL-FAIL-2", supplier),
      });
      expect(ok.statusCode).toBe(201);
      expect(await reservationStatus(db, txHash)).toBe("CONSUMED");
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("does not let a consumed payment be replayed", async () => {
    const { db, app } = await setup();
    try {
      const payer = Wallet.createRandom();
      const supplier = Wallet.createRandom();
      const txHash = "0x" + "c2".repeat(32);
      const first = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, txHash) },
        payload: body("DEAL-REPLAY-1", supplier),
      });
      expect(first.statusCode).toBe(201);
      const replay = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, txHash) },
        payload: body("DEAL-REPLAY-2", supplier),
      });
      expect(replay.statusCode).toBe(402);
      expect(replay.json().error).toMatch(/already redeemed/);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("lets exactly one of several concurrent requests with the same payment proceed", async () => {
    const { db, app } = await setup();
    try {
      const payer = Wallet.createRandom();
      const supplier = Wallet.createRandom();
      const txHash = "0x" + "c3".repeat(32);
      const results = await Promise.all(
        [0, 1, 2].map((i) =>
          app.inject({
            method: "POST",
            url: "/api/x402/deals",
            headers: { "x-payment": proof(payer.address, txHash) },
            payload: body("DEAL-RACE-" + i, supplier),
          })
        )
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 402, 402]);
    } finally {
      await app.close();
      await db.close();
    }
  });

  it("reclaims a RESERVED row older than the reservation window and ignores a fresh one", async () => {
    const { db, app } = await setup();
    try {
      const payer = Wallet.createRandom();
      const supplier = Wallet.createRandom();
      const stale = "0x" + "c4".repeat(32);
      const fresh = "0x" + "c5".repeat(32);
      const tenMinutesAgo = Date.now() - 11 * 60 * 1000;
      await db.run(
        "INSERT INTO x402_payment_reservations (payment_ref, payer_address, resource, amount_base_units, status, reservation_id, reserved_at_ms) VALUES (?, ?, ?, ?, 'RESERVED', ?, ?)",
        [stale, payer.address, "/api/x402/deals", "100000", "crashed-holder", tenMinutesAgo]
      );
      await db.run(
        "INSERT INTO x402_payment_reservations (payment_ref, payer_address, resource, amount_base_units, status, reservation_id, reserved_at_ms) VALUES (?, ?, ?, ?, 'RESERVED', ?, ?)",
        [fresh, payer.address, "/api/x402/deals", "100000", "live-holder", Date.now()]
      );

      const reclaimed = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, stale) },
        payload: body("DEAL-STALE", supplier),
      });
      expect(reclaimed.statusCode).toBe(201);
      expect(await reservationStatus(db, stale)).toBe("CONSUMED");

      const blocked = await app.inject({
        method: "POST",
        url: "/api/x402/deals",
        headers: { "x-payment": proof(payer.address, fresh) },
        payload: body("DEAL-FRESH", supplier),
      });
      expect(blocked.statusCode).toBe(402);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
