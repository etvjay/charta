import { describe, it, expect, afterEach } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

type App = Awaited<ReturnType<typeof buildApp>>;

const PAY_TO = "0x" + "22".repeat(20);
const ASSET = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const SQ = Wallet.createRandom();
const PAYER = Wallet.createRandom();
const VER = Wallet.createRandom();
const KEYS = { SQ: "qie_live_r2x402_sq_01", VER: "qie_live_r2x402_ver_01" };

const openDbs: DbClient[] = [];

afterEach(async () => {
  while (openDbs.length) await openDbs.pop()!.close();
});

async function setup() {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: {
      [KEYS.SQ]: { actorAddress: SQ.address, qieId: "squatter.qie" },
      [KEYS.VER]: { actorAddress: VER.address, qieId: "verifier.qie" },
    },
    verifierAddresses: [VER.address],
    x402Config: { payTo: PAY_TO, asset: ASSET, network: "qie-1983", priceBaseUnits: "100000", verifier: new StaticX402Verifier() },
  });
  return { db, app };
}

async function post(app: App, key: string, wallet: Wallet, url: string, payload: unknown) {
  const h = await signAuthHeaders(wallet, key, "POST", url, payload);
  return app.inject({ method: "POST", url, headers: h, payload: payload as object });
}

function leg(qieId: string, overrides: Record<string, unknown> = {}) {
  return {
    legIndex: 0,
    title: "Agent Task",
    actorQieId: qieId,
    observerAddresses: [],
    amountBaseUnits: "1000000",
    approvalThreshold: 1,
    approverAddresses: [PAYER.address],
    terms: { job: "inference" },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
    ...overrides,
  };
}

function body(dealId: string, legs: unknown[]) {
  return { dealId, expiresAt: Math.floor(Date.now() / 1000) + 3600, legs };
}

function header(txHash: string) {
  return Buffer.from(JSON.stringify({ payer: PAYER.address, txHash, amountBaseUnits: "100000" }), "utf8").toString("base64");
}

async function reservationStatus(db: DbClient, txHash: string): Promise<string | undefined> {
  return (await db.get<{ status: string }>("SELECT status FROM x402_payment_reservations WHERE payment_ref = ?", [txHash]))?.status;
}

async function seedNames(app: App) {
  const est = (qieId: string, legalName: string) =>
    post(app, KEYS.SQ, SQ, "/api/orgs/establish", { qieId, legalName, jurisdiction: "SG", spendingPubKey: SQ.signingKey.publicKey });
  expect((await est("pending.qie", "Pending Corp")).statusCode).toBe(201);
  expect((await est("acme.qie", "Acme Corp")).statusCode).toBe(201);
  expect((await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify", undefined)).statusCode).toBe(200);
}

describe("Round 2 x402 B4: no QIE ID oracle before payment", () => {
  it("anonymous requests for an unknown, an unverified, and a verified ID get the same 402 shape", async () => {
    const { app } = await setup();
    await seedNames(app);
    const responses = [];
    for (const qieId of ["ghost.qie", "pending.qie", "acme.qie"]) {
      const r = await app.inject({ method: "POST", url: "/api/x402/deals", payload: body("DEAL-ANON-" + qieId.split(".")[0], [leg(qieId)]) });
      expect(r.statusCode).toBe(402);
      expect(typeof r.headers["payment-required"]).toBe("string");
      responses.push(r);
    }
    const shape = responses.map((r) => {
      const json = r.json() as { accepts: Array<Record<string, unknown>> };
      const { resource: _resource, ...requirement } = json.accepts[0];
      return { ...json, accepts: [requirement] };
    });
    expect(shape[1]).toEqual(shape[0]);
    expect(shape[2]).toEqual(shape[0]);
    expect(shape[0].error).toBe("Payment Required");
    expect(responses[0].body).not.toContain("ghost");
  });

  it("a paid request naming an unknown ID gets 400 'Invalid deal legs' with no QIE ID detail", async () => {
    const { db, app } = await setup();
    await seedNames(app);
    const tx = "0x" + "d1".repeat(32);
    const r = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-GHOST", [leg("ghost.qie")]),
    });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "Invalid deal legs" });
    expect(r.body).not.toContain("ghost");
    expect(await reservationStatus(db, tx)).toBe("RELEASED");
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-X402-GHOST"])).toBeUndefined();
  });

  it("a paid request naming an unverified ID gets 400 'Invalid deal legs' and does not consume the payment", async () => {
    const { db, app } = await setup();
    await seedNames(app);
    const tx = "0x" + "d2".repeat(32);
    const r = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-PENDING", [leg("pending.qie")]),
    });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "Invalid deal legs" });
    expect(r.body).not.toContain("pending");
    expect(await reservationStatus(db, tx)).toBe("RELEASED");
  });

  it("a paid request with a mismatched explicit address for a verified ID also gets the generic 400", async () => {
    const { app } = await setup();
    await seedNames(app);
    const r = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header("0x" + "d3".repeat(32)) },
      payload: body("DEAL-X402-MISMATCH", [leg("acme.qie", { actorAddress: PAYER.address, actorSpendingPubKey: PAYER.signingKey.publicKey })]),
    });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "Invalid deal legs" });
  });

  it("after the name is verified, the same payment is still unspent and creates the deal (201, then CONSUMED)", async () => {
    const { db, app } = await setup();
    await seedNames(app);
    const tx = "0x" + "d4".repeat(32);
    const payload = body("DEAL-X402-LATER", [leg("pending.qie")]);
    const first = await app.inject({ method: "POST", url: "/api/x402/deals", headers: { "x-payment": header(tx) }, payload });
    expect(first.statusCode).toBe(400);
    expect(await reservationStatus(db, tx)).toBe("RELEASED");

    expect((await post(app, KEYS.VER, VER, "/api/qie-id/pending.qie/verify", undefined)).statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: "/api/x402/deals", headers: { "x-payment": header(tx) }, payload });
    expect(second.statusCode).toBe(201);
    expect(second.json().x402PaymentRef).toBe(tx);
    expect(await reservationStatus(db, tx)).toBe("CONSUMED");
  });

  it("a paid request naming a verified ID creates the deal immediately", async () => {
    const { db, app } = await setup();
    await seedNames(app);
    const tx = "0x" + "d5".repeat(32);
    const r = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": header(tx) },
      payload: body("DEAL-X402-VERIFIED", [leg("acme.qie")]),
    });
    expect(r.statusCode).toBe(201);
    expect(await reservationStatus(db, tx)).toBe("CONSUMED");
  });
});
