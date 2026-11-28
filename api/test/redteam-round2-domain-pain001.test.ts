import { describe, it, expect, afterEach } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { parsePain001ToDeal, type Pain001ActorMapping } from "../src/adapters/pain001Parser.js";
import { HttpError } from "../src/services/dealService.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

type App = Awaited<ReturnType<typeof buildApp>>;

const ORG = Wallet.createRandom();
const SUP = Wallet.createRandom();
const KEYS = { ORG: "qie_live_r2pain_org_01" };

const openDbs: DbClient[] = [];

afterEach(async () => {
  while (openDbs.length) await openDbs.pop()!.close();
});

async function harness() {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: { [KEYS.ORG]: { actorAddress: ORG.address, qieId: "buyer.qie" } },
  });
  return { db, app };
}

async function post(app: App, wallet: Wallet, url: string, payload: unknown) {
  const h = await signAuthHeaders(wallet, KEYS.ORG, "POST", url, payload);
  return app.inject({ method: "POST", url, headers: h, payload: payload as object });
}

async function totalAuditRows(db: DbClient): Promise<number> {
  return Number((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events"))!.n);
}

const expiresAt = () => Math.floor(Date.now() / 1000) + 7200;

function leg(legIndex: number) {
  return {
    legIndex,
    title: "Supply " + legIndex,
    actorAddress: SUP.address,
    actorSpendingPubKey: SUP.signingKey.publicKey,
    observerAddresses: [],
    amountBaseUnits: "1000",
    approvalThreshold: 1,
    approverAddresses: [ORG.address],
    terms: { po: "PO-" + legIndex },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
  };
}

function jsonDeal(dealId: string, count: number) {
  return { dealId, expiresAt: expiresAt(), legs: Array.from({ length: count }, (_, i) => leg(i)) };
}

function block(i: number, creditor = "Sup"): string {
  return `<CdtTrfTxInf><PmtId><EndToEndId>E2E-${i}</EndToEndId></PmtId><Amt><InstdAmt Ccy="USDC">10.00</InstdAmt></Amt><Cdtr><Nm>${creditor}</Nm></Cdtr></CdtTrfTxInf>`;
}

function painXml(msgId: string, count: number, creditor = "Sup"): string {
  const blocks = Array.from({ length: count }, (_, i) => block(i, creditor)).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document><CstmrCdtTrfInitn><GrpHdr><MsgId>${msgId}</MsgId></GrpHdr><PmtInf>${blocks}</PmtInf></CstmrCdtTrfInitn></Document>`;
}

const defaultMapping: Record<string, Pain001ActorMapping> = {
  default: { actorAddress: SUP.address, actorSpendingPubKey: SUP.signingKey.publicKey, approverAddresses: [ORG.address] },
};

describe("Round 2 B5: one leg cap (1 to 255 legs, legIndex 0 to 254) on JSON and pain.001, before any write", () => {
  it("JSON: 255 legs pass (201)", async () => {
    const { app } = await harness();
    const r = await post(app, ORG, "/api/deals", jsonDeal("DEAL-R2-255", 255));
    expect(r.statusCode).toBe(201);
    expect(r.json().legs ?? r.json().dealId).toBeTruthy();
  });

  it("JSON: 256 legs are rejected with 400 and write no audit rows", async () => {
    const { db, app } = await harness();
    const before = await totalAuditRows(db);
    const r = await post(app, ORG, "/api/deals", jsonDeal("DEAL-R2-256J", 256));
    expect(r.statusCode).toBe(400);
    expect(await totalAuditRows(db)).toBe(before);
  });

  it("pain.001: 255 legs pass (201)", async () => {
    const { app } = await harness();
    const body = { xml: painXml("MSG-R2-255", 255), expiresAt: expiresAt(), actorMapping: defaultMapping };
    const r = await post(app, ORG, "/api/deals/from-pain001", body);
    expect(r.statusCode).toBe(201);
  });

  it("pain.001: 256 legs return 400 (not 201 with legIndex 255) and write no compliance or audit rows", async () => {
    const { db, app } = await harness();
    const before = await totalAuditRows(db);
    const body = { xml: painXml("MSG-R2-256", 256), expiresAt: expiresAt(), actorMapping: defaultMapping };
    const r = await post(app, ORG, "/api/deals/from-pain001", body);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("A deal must have 1 to 255 legs");
    expect(await totalAuditRows(db)).toBe(before);
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["MSG-R2-256"])).toBeUndefined();
  });

  it("pain.001: 257 legs return 400 with no 500 and no audit rows", async () => {
    const { db, app } = await harness();
    const before = await totalAuditRows(db);
    const body = { xml: painXml("MSG-R2-257", 257), expiresAt: expiresAt(), actorMapping: defaultMapping };
    const r = await post(app, ORG, "/api/deals/from-pain001", body);
    expect(r.statusCode).toBe(400);
    expect(await totalAuditRows(db)).toBe(before);
  });

  it("the shared bounds reject 0 legs and legIndex 255 on the JSON path", async () => {
    const { db, app } = await harness();
    const before = await totalAuditRows(db);
    const r0 = await post(app, ORG, "/api/deals", { dealId: "DEAL-R2-0", expiresAt: expiresAt(), legs: [] });
    expect(r0.statusCode).toBe(400);
    const r255 = await post(app, ORG, "/api/deals", { dealId: "DEAL-R2-IDX", expiresAt: expiresAt(), legs: [leg(255)] });
    expect(r255.statusCode).toBe(400);
    expect(await totalAuditRows(db)).toBe(before);
  });
});

describe("Round 2 B6: pain.001 parser is linear on unclosed openers", () => {
  it("20,000 unclosed CdtTrfTxInf openers throw Malformed pain.001 in under 300 ms", () => {
    const xml = `<?xml version="1.0"?><Document><MsgId>MSG-SPEED-1</MsgId>` + "<CdtTrfTxInf>".repeat(20000);
    const start = performance.now();
    let caught: unknown;
    try {
      parsePain001ToDeal(xml, defaultMapping, expiresAt());
    } catch (err) {
      caught = err;
    }
    const elapsed = performance.now() - start;
    console.info(`pain.001 parser, 20000 unclosed openers: ${elapsed.toFixed(2)} ms`);
    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).statusCode).toBe(400);
    expect((caught as HttpError).message).toBe("Malformed pain.001");
    expect(elapsed).toBeLessThan(300);
  });

  it("20,000 openers with no closing bracket also throw Malformed pain.001 in under 300 ms", () => {
    const xml = `<?xml version="1.0"?><Document><MsgId>MSG-SPEED-2</MsgId>` + "<CdtTrfTxInf".repeat(20000);
    const start = performance.now();
    let caught: unknown;
    try {
      parsePain001ToDeal(xml, defaultMapping, expiresAt());
    } catch (err) {
      caught = err;
    }
    expect(performance.now() - start).toBeLessThan(300);
    expect((caught as HttpError).message).toBe("Malformed pain.001");
  });

  it("the route returns 400 for 20,000 unclosed openers", async () => {
    const { app } = await harness();
    const xml = `<?xml version="1.0"?><Document><MsgId>MSG-SPEED-3</MsgId>` + "<CdtTrfTxInf>".repeat(20000);
    const r = await post(app, ORG, "/api/deals/from-pain001", { xml, expiresAt: expiresAt(), actorMapping: defaultMapping });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("Malformed pain.001");
  });

  it("an opener with no closer after valid blocks is still a 400 (no silent drop)", () => {
    const xml = `<Document><MsgId>MSG-TRAIL</MsgId>${block(0)}<CdtTrfTxInf><Amt>`;
    expect(() => parsePain001ToDeal(xml, defaultMapping, expiresAt())).toThrow("Malformed pain.001");
  });

  it("valid multi-leg XML still parses to one leg per block, with tags matched case-insensitively", () => {
    const xml = `<Document><MsgId>MSG-OK</MsgId><cdttrftxinf><EndToEndId>A</EndToEndId><InstdAmt>1.50</InstdAmt><Cdtr><Nm>Sup</Nm></Cdtr></CDTTRFTXINF>${block(1)}</Document>`;
    const deal = parsePain001ToDeal(xml, defaultMapping, expiresAt());
    expect(deal.dealId).toBe("MSG-OK");
    expect(deal.legs.map((l) => l.amountBaseUnits)).toEqual(["1500000", "10000000"]);
    expect(deal.legs[0].terms.endToEndId).toBe("A");
    expect(deal.legs[1].terms.endToEndId).toBe("E2E-1");
  });
});

describe("Round 2 B7: creditor mapping uses own keys only", () => {
  it("a creditor named constructor uses the default mapping", () => {
    const deal = parsePain001ToDeal(painXml("MSG-CTOR", 1, "constructor"), defaultMapping, expiresAt());
    expect(deal.legs[0].actorAddress).toBe(SUP.address);
    expect(deal.legs[0].actorSpendingPubKey).toBe(SUP.signingKey.publicKey);
  });

  it("a creditor named __proto__ or toString uses the default mapping", () => {
    for (const name of ["__proto__", "toString"]) {
      const deal = parsePain001ToDeal(painXml("MSG-" + name.replace(/_/g, ""), 1, name), defaultMapping, expiresAt());
      expect(deal.legs[0].actorAddress, name).toBe(SUP.address);
    }
  });

  it("a creditor named constructor with no default mapping is rejected (400)", () => {
    expect(() => parsePain001ToDeal(painXml("MSG-CTOR2", 1, "constructor"), {}, expiresAt())).toThrow(
      'No wallet/pubKey mapping provided for creditor "constructor"'
    );
  });

  it("an explicit own mapping for constructor is used", () => {
    const other = Wallet.createRandom();
    const mapping = { ...defaultMapping, constructor: { actorAddress: other.address, actorSpendingPubKey: other.signingKey.publicKey } };
    const deal = parsePain001ToDeal(painXml("MSG-CTOR3", 1, "constructor"), mapping, expiresAt());
    expect(deal.legs[0].actorAddress).toBe(other.address);
  });
});
