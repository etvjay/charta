import { describe, it, expect, afterEach, vi } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { DealService } from "../src/services/dealService.js";
import type { IQiePassAdapter } from "../src/adapters/qiePassAdapter.js";
import type { IRelayerAdapter } from "../src/services/chainSyncService.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";
import { webhookTestConfig } from "./helpers/webhookTestConfig.js";

type App = Awaited<ReturnType<typeof buildApp>>;

const ORG = Wallet.createRandom();
const SUP = Wallet.createRandom();
const OUT = Wallet.createRandom();
const KEYS = { ORG: "qie_live_rt_domain_org_01", SUP: "qie_live_rt_domain_sup_01", OUT: "qie_live_rt_domain_out_01" };

class ToggleQiePass implements IQiePassAdapter {
  verified = true;
  constructor(private readonly addresses: string[]) {}
  async isVerified(address: string): Promise<boolean> {
    return this.verified && this.addresses.some((a) => a.toLowerCase() === address.toLowerCase());
  }
}

const openDbs: DbClient[] = [];

async function harness(extra: Record<string, unknown> = {}) {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: {
      [KEYS.ORG]: { actorAddress: ORG.address, qieId: "buyer.qie" },
      [KEYS.SUP]: { actorAddress: SUP.address, qieId: "supplier.qie" },
      [KEYS.OUT]: { actorAddress: OUT.address, qieId: "outsider.qie" },
    },
    ...extra,
  });
  return { db, app };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (openDbs.length) await openDbs.pop()!.close();
});

function leg(overrides: Record<string, unknown> = {}) {
  return {
    legIndex: 0,
    title: "Supply",
    actorAddress: SUP.address,
    actorSpendingPubKey: SUP.signingKey.compressedPublicKey,
    observerAddresses: [],
    amountBaseUnits: "1000000",
    approvalThreshold: 1,
    approverAddresses: [ORG.address],
    terms: { po: "PO-RT" },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
    ...overrides,
  };
}

function deal(dealId: string, overrides: Record<string, unknown> = {}) {
  return { dealId, expiresAt: Math.floor(Date.now() / 1000) + 3600, legs: [leg()], ...overrides };
}

async function post(app: App, key: string, wallet: Wallet, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const h = await signAuthHeaders(wallet, key, "POST", url, payload);
  return app.inject({ method: "POST", url, headers: { ...h, ...headers }, payload: payload as object | undefined });
}

async function get(app: App, key: string, wallet: Wallet, url: string) {
  const h = await signAuthHeaders(wallet, key, "GET", url);
  return app.inject({ method: "GET", url, headers: h });
}

async function countAudit(db: DbClient, dealId: string): Promise<number> {
  return Number((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events WHERE deal_id = ?", [dealId]))!.n);
}

function painXml(msgId: string, amount: string, creditor: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr><MsgId>${msgId}</MsgId></GrpHdr>
    <PmtInf>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>E2E-${msgId}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="USDC">${amount}</InstdAmt></Amt>
        <Cdtr><Nm>${creditor}</Nm></Cdtr>
      </CdtTrfTxInf>
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`;
}

const expiresAt = () => Math.floor(Date.now() / 1000) + 7200;

describe("red-team domain fixes: deal creation (D-2, D-3, D-7, D-11)", () => {
  it("D-2: rejects org: dealIds (case-insensitive) with 400 and still accepts a normal dealId", async () => {
    const { app } = await harness();
    const r = await post(app, KEYS.ORG, ORG, "/api/deals", deal("org:victim.qie"));
    expect(r.statusCode).toBe(400);
    const upper = await post(app, KEYS.ORG, ORG, "/api/deals", deal("ORG:victim.qie"));
    expect(upper.statusCode).toBe(400);
    const ok = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-OK-D2"));
    expect(ok.statusCode).toBe(201);
  });

  it("D-3: a duplicate dealId from another caller returns 409 and appends no audit rows to the owner trail", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-VICTIM-D3"))).statusCode).toBe(201);
    const before = await countAudit(db, "DEAL-VICTIM-D3");
    const r = await post(app, KEYS.OUT, OUT, "/api/deals", deal("DEAL-VICTIM-D3"));
    expect(r.statusCode).toBe(409);
    expect(await countAudit(db, "DEAL-VICTIM-D3")).toBe(before);
  });

  it("D-3: an idempotent replay returns the stored response, appends no audit rows, and ignores a later KYC change", async () => {
    const qiePass = new ToggleQiePass([ORG.address, SUP.address]);
    const { db, app } = await harness({ qiePassAdapter: qiePass });
    const body = deal("DEAL-IDEM-D3", { requireVerifiedKyc: true });
    const first = await post(app, KEYS.ORG, ORG, "/api/deals", body, { "idempotency-key": "idem-rt-d3" });
    expect(first.statusCode).toBe(201);
    qiePass.verified = false;
    const before = await countAudit(db, "DEAL-IDEM-D3");
    const replay = await post(app, KEYS.ORG, ORG, "/api/deals", body, { "idempotency-key": "idem-rt-d3" });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().dealIdBytes32).toBe(first.json().dealIdBytes32);
    expect(await countAudit(db, "DEAL-IDEM-D3")).toBe(before);
  });

  it("D-7: rejects 17 approvers, 65 observers, and a threshold above the approver count (400); threshold 1 with one approver is 201", async () => {
    const { app } = await harness();
    const manyApprovers = Array.from({ length: 17 }, () => Wallet.createRandom().address);
    const r1 = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-APPR-17", { legs: [leg({ approverAddresses: manyApprovers })] }));
    expect(r1.statusCode).toBe(400);

    const manyObservers = Array.from({ length: 65 }, () => Wallet.createRandom().address);
    const r2 = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-OBS-65", { legs: [leg({ observerAddresses: manyObservers })] }));
    expect(r2.statusCode).toBe(400);

    const r3 = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-THR-255", { legs: [leg({ approvalThreshold: 255 })] }));
    expect(r3.statusCode).toBe(400);

    const r4 = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-THR-1", { legs: [leg({ approvalThreshold: 1 })] }));
    expect(r4.statusCode).toBe(201);
  });

  it("D-11: rejects an amount with leading zeros (400) and stores a normal amount normalized", async () => {
    const { db, app } = await harness();
    const bad = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-ZERO-D11", { legs: [leg({ amountBaseUnits: "00010000000" })] }));
    expect(bad.statusCode).toBe(400);
    const ok = await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-OK-D11"));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().totalAmountBaseUnits).toBe("1000000");
    const row = await db.get<{ total_amount_base_units: string }>("SELECT total_amount_base_units FROM deals WHERE deal_id = ?", ["DEAL-OK-D11"]);
    expect(row!.total_amount_base_units).toBe("1000000");
  });
});

describe("red-team domain fixes: reads, keys, pain.001, cancel (D-4, D-5, D-6, D-13)", () => {
  it("D-4: an outsider gets identical 404 bodies for an existing deal and a missing deal", async () => {
    const { app } = await harness();
    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-HIDE-D4"))).statusCode).toBe(201);
    const existing = await get(app, KEYS.OUT, OUT, "/api/deals/DEAL-HIDE-D4");
    const missing = await get(app, KEYS.OUT, OUT, "/api/deals/DEAL-NOPE-D4");
    expect(existing.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(existing.body).toBe(missing.body);
    const viewExisting = await get(app, KEYS.OUT, OUT, "/api/deals/DEAL-HIDE-D4/view");
    const viewMissing = await get(app, KEYS.OUT, OUT, "/api/deals/DEAL-NOPE-D4/view");
    expect(viewExisting.statusCode).toBe(404);
    expect(viewExisting.body).toBe(viewMissing.body);
  });

  it("D-5: issues a key for a foreign qieId with 403 and for the caller's own established qieId with 201", async () => {
    const { app } = await harness();
    const establishSup = { qieId: "supplier.qie", legalName: "Supplier Corp", jurisdiction: "NL", spendingPubKey: SUP.signingKey.compressedPublicKey };
    expect((await post(app, KEYS.SUP, SUP, "/api/orgs/establish", establishSup)).statusCode).toBe(201);

    const foreign = { actorAddress: ORG.address, qieId: "supplier.qie", role: "OPERATOR" };
    const r403 = await post(app, KEYS.ORG, ORG, "/api/orgs/keys", foreign);
    expect(r403.statusCode).toBe(403);

    const establishOrg = { qieId: "buyer.qie", legalName: "Buyer Ltd", jurisdiction: "US", spendingPubKey: ORG.signingKey.compressedPublicKey };
    expect((await post(app, KEYS.ORG, ORG, "/api/orgs/establish", establishOrg)).statusCode).toBe(201);
    const own = { actorAddress: ORG.address, qieId: "buyer.qie", role: "OPERATOR" };
    const r201 = await post(app, KEYS.ORG, ORG, "/api/orgs/keys", own);
    expect(r201.statusCode).toBe(201);
  });

  it("D-6: a pain.001 import with an invalid actor address returns 400 and stores nothing; a valid import succeeds", async () => {
    const { db, app } = await harness();
    const bad = {
      xml: painXml("MSG-PAIN-BAD-D6", "1250.50", "Supplier Corp"),
      expiresAt: expiresAt(),
      actorMapping: { "Supplier Corp": { actorAddress: "0xdeadbeef", actorSpendingPubKey: SUP.signingKey.compressedPublicKey } },
    };
    const r = await post(app, KEYS.ORG, ORG, "/api/deals/from-pain001", bad);
    expect(r.statusCode).toBe(400);
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["MSG-PAIN-BAD-D6"])).toBeUndefined();
    expect(await countAudit(db, "MSG-PAIN-BAD-D6")).toBe(0);

    const good = {
      xml: painXml("MSG-PAIN-OK-D6", "1250.50", "Supplier Corp"),
      expiresAt: expiresAt(),
      actorMapping: { "Supplier Corp": { actorAddress: SUP.address, actorSpendingPubKey: SUP.signingKey.compressedPublicKey } },
    };
    expect((await post(app, KEYS.ORG, ORG, "/api/deals/from-pain001", good)).statusCode).toBe(201);
  });

  it("D-6: a pain.001 import with more than 16 approvers returns 400", async () => {
    const { app } = await harness();
    const approvers = Array.from({ length: 17 }, () => Wallet.createRandom().address);
    const body = {
      xml: painXml("MSG-PAIN-APPR-D6", "10.00", "Supplier Corp"),
      expiresAt: expiresAt(),
      actorMapping: { "Supplier Corp": { actorAddress: SUP.address, actorSpendingPubKey: SUP.signingKey.compressedPublicKey, approverAddresses: approvers } },
    };
    expect((await post(app, KEYS.ORG, ORG, "/api/deals/from-pain001", body)).statusCode).toBe(400);
  });

  it("D-13: cancelling a deal that became FUNDED between read and write returns 409 and keeps FUNDED", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-CANCEL-RACE"))).statusCode).toBe(201);
    const original = DealService.prototype.getDealRecord;
    vi.spyOn(DealService.prototype, "getDealRecord").mockImplementation(async function (this: DealService, dealId: string) {
      const rec = await original.call(this, dealId);
      await db.run("UPDATE deals SET status = 'FUNDED' WHERE deal_id = ?", [dealId]);
      return rec;
    });
    const r = await post(app, KEYS.ORG, ORG, "/api/deals/DEAL-CANCEL-RACE/cancel");
    expect(r.statusCode).toBe(409);
    const row = await db.get<{ status: string }>("SELECT status FROM deals WHERE deal_id = ?", ["DEAL-CANCEL-RACE"]);
    expect(row!.status).toBe("FUNDED");
  });

  it("D-13: cancelling a DRAFT deal returns 200 and a funded deal returns 409", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-DRAFT-CANCEL"))).statusCode).toBe(201);
    const ok = await post(app, KEYS.ORG, ORG, "/api/deals/DEAL-DRAFT-CANCEL/cancel");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe("CANCELLED");

    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-FUNDED-CANCEL"))).statusCode).toBe(201);
    await db.run("UPDATE deals SET status = 'FUNDED' WHERE deal_id = ?", ["DEAL-FUNDED-CANCEL"]);
    const conflict = await post(app, KEYS.ORG, ORG, "/api/deals/DEAL-FUNDED-CANCEL/cancel");
    expect(conflict.statusCode).toBe(409);
    const row = await db.get<{ status: string }>("SELECT status FROM deals WHERE deal_id = ?", ["DEAL-FUNDED-CANCEL"]);
    expect(row!.status).toBe("FUNDED");
  });
});

describe("red-team domain fixes: error mapping and webhook route (D-15, D-16)", () => {
  it("D-16: a relayer infrastructure error returns 503 with a fixed message and no internal detail", async () => {
    const failing: IRelayerAdapter = {
      relayClaimToStealth: async () => {
        throw new Error("getaddrinfo ENOTFOUND rpc.internal.example:8545");
      },
      relayJoinSplit: async () => {
        throw new Error("unused");
      },
    };
    const { app } = await harness({ relayerAdapter: failing });
    expect((await post(app, KEYS.ORG, ORG, "/api/deals", deal("DEAL-RELAY-D16"))).statusCode).toBe(201);
    const claim = {
      legIndex: 0,
      stealthAddress: "0x" + "22".repeat(20),
      amountBaseUnits: "1000000",
      salt: "0x" + "77".repeat(32),
      deadline: 9999999999,
      signature: "0x" + "00".repeat(65),
    };
    const r = await post(app, KEYS.SUP, SUP, "/api/deals/DEAL-RELAY-D16/relay-claim", claim);
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toBe("Relayer temporarily unavailable");
    expect(r.body).not.toContain("ENOTFOUND");
  });

  it("D-15: POST /api/webhooks rejects duplicate events, unknown event types, and non-string urls (400)", async () => {
    const { app } = await harness(webhookTestConfig());
    const url = "https://erp.example.com/qie-hook";
    expect((await post(app, KEYS.ORG, ORG, "/api/webhooks", { url, events: ["deal.funded", "deal.funded"] })).statusCode).toBe(400);
    expect((await post(app, KEYS.ORG, ORG, "/api/webhooks", { url, events: ["bogus.event"] })).statusCode).toBe(400);
    expect((await post(app, KEYS.ORG, ORG, "/api/webhooks", { url: 42, events: ["deal.funded"] })).statusCode).toBe(400);
    expect((await post(app, KEYS.ORG, ORG, "/api/webhooks", { url, events: ["deal.funded", "leg.settled"] })).statusCode).toBe(201);
  });

  it("D-16: a qiedex quote with an invalid slippage returns 400 with the validation message", async () => {
    const { app } = await harness();
    const url = "/api/qiedex/quote?tokenIn=QIE&tokenOut=QUSDC&amountIn=1000&slippageBps=0";
    const h = await signAuthHeaders(ORG, KEYS.ORG, "GET", url);
    const r = await app.inject({ method: "GET", url, headers: h });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain("Slippage");
  });
});
