import { describe, it, expect, afterEach, vi } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";
import { ComplianceService } from "../src/services/complianceService.js";
import { testDbConfig } from "./helpers/db.js";

const PAY_TO = "0x" + "22".repeat(20);
const ASSET = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const PAYER = Wallet.createRandom();
const SUP = Wallet.createRandom();
const openDbs: DbClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (openDbs.length) await openDbs.pop()!.close();
});

function body(dealId: string) {
  return {
    dealId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    legs: [
      {
        legIndex: 0,
        title: "Supply",
        actorAddress: SUP.address,
        actorSpendingPubKey: SUP.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "1000000",
        approvalThreshold: 1,
        approverAddresses: [SUP.address],
        terms: { po: dealId },
        redactedFieldsForActor: [],
        redactedFieldsForObserver: [],
      },
    ],
  };
}

function header(txHash: string) {
  return Buffer.from(JSON.stringify({ payer: PAYER.address, txHash, amountBaseUnits: "100000" }), "utf8").toString("base64");
}

async function setup() {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: {},
    x402Config: { payTo: PAY_TO, asset: ASSET, network: "qie-1983", priceBaseUnits: "100000", verifier: new StaticX402Verifier() },
  });
  return { db, app };
}

describe("D-9: x402 consumption happens in the deal transaction", () => {
  it("the normal path creates the deal and marks the payment CONSUMED", async () => {
    const { db, app } = await setup();
    const tx = "0x" + "a1".repeat(32);
    const r = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-OK"),
    });
    expect(r.statusCode).toBe(201);
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-X402-OK"])).toBeDefined();
    const res = await db.get<{ status: string }>("SELECT status FROM x402_payment_reservations WHERE payment_ref = ?", [tx]);
    expect(res!.status).toBe("CONSUMED");
  });

  it("when the lease is lost mid-flow, no deal is created and the payment cannot be reused", async () => {
    const { db, app } = await setup();
    const tx = "0x" + "b2".repeat(32);
    const original = ComplianceService.prototype.evaluateDealCompliance;
    vi.spyOn(ComplianceService.prototype, "evaluateDealCompliance").mockImplementation(async function (this: ComplianceService, ...args: Parameters<typeof original>) {
      const verdict = await original.apply(this, args);
      // Another holder takes over the reservation while this request is still working.
      await db.run("UPDATE x402_payment_reservations SET reservation_id = 'taken-by-other' WHERE payment_ref = ?", [tx]);
      return verdict;
    });
    const first = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-LOST"),
    });
    expect(first.statusCode).toBe(409);
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-X402-LOST"])).toBeUndefined();

    vi.restoreAllMocks();
    const second = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-REUSE"),
    });
    expect(second.statusCode).toBe(402);
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-X402-REUSE"])).toBeUndefined();
  });
});
