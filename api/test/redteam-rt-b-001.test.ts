import { describe, it, expect, afterEach, vi } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

type App = Awaited<ReturnType<typeof buildApp>>;

const SQ = Wallet.createRandom();
const BUY = Wallet.createRandom();
const VER = Wallet.createRandom();
const OTH = Wallet.createRandom();
const KEYS = {
  SQ: "qie_live_rtb1_sq_01",
  BUY: "qie_live_rtb1_buy_01",
  VER: "qie_live_rtb1_ver_01",
  OTH: "qie_live_rtb1_oth_01",
};

const openDbs: DbClient[] = [];

async function harness(extra: Record<string, unknown> = {}) {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: {
      [KEYS.SQ]: { actorAddress: SQ.address, qieId: "squatter.qie" },
      [KEYS.BUY]: { actorAddress: BUY.address, qieId: "buyer.qie" },
      [KEYS.VER]: { actorAddress: VER.address, qieId: "verifier.qie" },
      [KEYS.OTH]: { actorAddress: OTH.address, qieId: "other.qie" },
    },
    verifierAddresses: [VER.address],
    ...extra,
  });
  return { db, app };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (openDbs.length) await openDbs.pop()!.close();
});

async function post(app: App, key: string, wallet: Wallet, url: string, payload?: unknown) {
  const h = await signAuthHeaders(wallet, key, "POST", url, payload);
  return app.inject({ method: "POST", url, headers: h, payload: payload as object | undefined });
}

async function get(app: App, key: string, wallet: Wallet, url: string) {
  const h = await signAuthHeaders(wallet, key, "GET", url);
  return app.inject({ method: "GET", url, headers: h });
}

function establishBody(qieId: string, spendingPubKey: string, overrides: Record<string, string> = {}) {
  return { qieId, legalName: "Acme Global Imports", jurisdiction: "SG", spendingPubKey, ...overrides };
}

async function establishAcme(app: App, overrides: Record<string, string> = {}) {
  return post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey, overrides));
}

function qieLeg(overrides: Record<string, unknown> = {}) {
  return {
    legIndex: 0,
    title: "Supply",
    actorQieId: "acme.qie",
    observerAddresses: [],
    amountBaseUnits: "1000000",
    approvalThreshold: 1,
    approverAddresses: [BUY.address],
    terms: { po: "PO-RTB1" },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
    ...overrides,
  };
}

function deal(dealId: string, legs: unknown[]) {
  return { dealId, expiresAt: Math.floor(Date.now() / 1000) + 3600, legs };
}

async function dealRows(db: DbClient, dealId: string): Promise<number> {
  return Number((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM deals WHERE deal_id = ?", [dealId]))!.n);
}

async function verifyAudit(db: DbClient, qieId: string): Promise<number> {
  return Number(
    (await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_events WHERE deal_id = ? AND action = 'BUSINESS_VERIFIED'",
      [`org:${qieId}`]
    ))!.n
  );
}

const NOT_VERIFIED = "QIE ID acme.qie is not established and operator-verified";

describe("RT-B-001 verified payouts: profile field", () => {
  it("a new profile starts with operatorVerifiedAt null on establish and on lookup", async () => {
    const { app } = await harness();
    const est = await establishAcme(app);
    expect(est.statusCode).toBe(201);
    expect(est.json().operatorVerifiedAt).toBeNull();
    const look = await get(app, KEYS.BUY, BUY, "/api/qie-id/acme.qie");
    expect(look.statusCode).toBe(200);
    expect(look.json().operatorVerifiedAt).toBeNull();
  });
});

describe("RT-B-001 verified payouts: squatter cannot receive payouts through an unverified QIE ID", () => {
  it("an unverified acme.qie rejects a deal leg with actorQieId alone (400) and no deal row is created", async () => {
    const { db, app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const r = await post(app, KEYS.BUY, BUY, "/api/deals", deal("DEAL-RTB1-SQ-1", [qieLeg()]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(NOT_VERIFIED);
    expect(await dealRows(db, "DEAL-RTB1-SQ-1")).toBe(0);
  });

  it("an unverified acme.qie still rejects when the leg also gives the matching address and key (400)", async () => {
    const { db, app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const leg = qieLeg({ actorAddress: SQ.address, actorSpendingPubKey: SQ.signingKey.publicKey });
    const r = await post(app, KEYS.BUY, BUY, "/api/deals", deal("DEAL-RTB1-SQ-2", [leg]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(NOT_VERIFIED);
    expect(await dealRows(db, "DEAL-RTB1-SQ-2")).toBe(0);
  });

  it("the same rule applies to POST /api/deals/from-pain001", async () => {
    const { db, app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03"><CstmrCdtTrfInitn><GrpHdr><MsgId>MSG-RTB1-PAIN</MsgId></GrpHdr><PmtInf><CdtTrfTxInf><PmtId><EndToEndId>E2E-RTB1</EndToEndId></PmtId><Amt><InstdAmt Ccy="USDC">10.00</InstdAmt></Amt><Cdtr><Nm>Acme Global</Nm></Cdtr></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`;
    const payload = {
      xml,
      expiresAt: Math.floor(Date.now() / 1000) + 7200,
      actorMapping: { "Acme Global": { actorQieId: "acme.qie", actorAddress: SQ.address, actorSpendingPubKey: SQ.signingKey.publicKey } },
    };
    const r = await post(app, KEYS.BUY, BUY, "/api/deals/from-pain001", payload);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(NOT_VERIFIED);
    expect(await dealRows(db, "MSG-RTB1-PAIN")).toBe(0);
  });

  it("a leg naming an unregistered QIE ID is rejected even with explicit address and key (400, no deal row)", async () => {
    const { db, app } = await harness();
    const leg = qieLeg({ actorQieId: "ghost.qie", actorAddress: SQ.address, actorSpendingPubKey: SQ.signingKey.publicKey });
    const r = await post(app, KEYS.BUY, BUY, "/api/deals", deal("DEAL-RTB1-GHOST", [leg]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("QIE ID ghost.qie is not established and operator-verified");
    expect(await dealRows(db, "DEAL-RTB1-GHOST")).toBe(0);
  });
});

describe("RT-B-001 verified payouts: operator verification", () => {
  it("after the verifier calls POST /api/qie-id/acme.qie/verify, the same deal returns 201", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const v = await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify");
    expect(v.statusCode).toBe(200);
    expect(typeof v.json().operatorVerifiedAt).toBe("string");
    const r = await post(app, KEYS.BUY, BUY, "/api/deals", deal("DEAL-RTB1-VER-1", [qieLeg()]));
    expect(r.statusCode).toBe(201);
  });

  it("a second verify keeps the original operatorVerifiedAt timestamp", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const first = (await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).json().operatorVerifiedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = (await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).json().operatorVerifiedAt;
    expect(second).toBe(first);
  });

  it("a key whose address is not in the verifier list gets 403 (ORG_ADMIN role)", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const r = await post(app, KEYS.OTH, OTH, "/api/qie-id/acme.qie/verify");
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Not authorized to verify QIE IDs");
  });

  it("an empty verifier list means nobody can verify (403)", async () => {
    const { app } = await harness({ verifierAddresses: [] });
    expect((await establishAcme(app)).statusCode).toBe(201);
    const r = await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify");
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Not authorized to verify QIE IDs");
  });

  it("a verifier-address key with a non-ORG_ADMIN role gets the existing role failure (403)", async () => {
    const { app } = await harness();
    const est = await post(app, KEYS.VER, VER, "/api/orgs/establish", establishBody("verifier.qie", VER.signingKey.publicKey));
    expect(est.statusCode).toBe(201);
    const issued = await post(app, KEYS.VER, VER, "/api/orgs/keys", { actorAddress: VER.address, qieId: "verifier.qie", role: "OPERATOR" });
    expect(issued.statusCode).toBe(201);
    const opKey = issued.json().rawApiKey as string;
    expect((await establishAcme(app)).statusCode).toBe(201);
    const r = await post(app, opKey, VER, "/api/qie-id/acme.qie/verify");
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/lacks permission/);
  });

  it("an unknown QIE ID gets 404 for an authorized verifier", async () => {
    const { app } = await harness();
    const r = await post(app, KEYS.VER, VER, "/api/qie-id/nobody.qie/verify");
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("QIE ID not established");
  });

  it("one successful verify writes exactly one BUSINESS_VERIFIED audit row, attributed to the verifier", async () => {
    const { db, app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).statusCode).toBe(200);
    expect(await verifyAudit(db, "acme.qie")).toBe(1);
    const row = await db.get<{ actor_address: string }>(
      "SELECT actor_address FROM audit_events WHERE deal_id = ? AND action = 'BUSINESS_VERIFIED'",
      ["org:acme.qie"]
    );
    expect(row!.actor_address).toBe(VER.address);
  });

  it("a failed verify (403 or 404) writes no BUSINESS_VERIFIED audit row", async () => {
    const { db, app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    expect((await post(app, KEYS.OTH, OTH, "/api/qie-id/acme.qie/verify")).statusCode).toBe(403);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/nobody.qie/verify")).statusCode).toBe(404);
    expect(await verifyAudit(db, "acme.qie")).toBe(0);
  });
});

describe("RT-B-001 verified payouts: verification resets when identity fields change", () => {
  it("changing spendingPubKey clears operatorVerifiedAt; identical values keep it", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    const verifiedAt = (await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).json().operatorVerifiedAt;
    expect(typeof verifiedAt).toBe("string");

    const same = await establishAcme(app);
    expect(same.statusCode).toBe(201);
    expect(same.json().operatorVerifiedAt).toBe(verifiedAt);
    expect((await get(app, KEYS.BUY, BUY, "/api/qie-id/acme.qie")).json().operatorVerifiedAt).toBe(verifiedAt);

    const changedKey = await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", OTH.signingKey.publicKey));
    expect(changedKey.statusCode).toBe(201);
    expect(changedKey.json().operatorVerifiedAt).toBeNull();
    expect((await get(app, KEYS.BUY, BUY, "/api/qie-id/acme.qie")).json().operatorVerifiedAt).toBeNull();
  });

  it("changing legalName or jurisdiction also clears operatorVerifiedAt", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify");
    const renamed = await establishAcme(app, { legalName: "Acme Renamed Ltd" });
    expect(renamed.json().operatorVerifiedAt).toBeNull();
    await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify");
    const moved = await establishAcme(app, { legalName: "Acme Renamed Ltd", jurisdiction: "HK" });
    expect(moved.json().operatorVerifiedAt).toBeNull();
  });

  it("after a reset the unverified name is rejected again for payouts", async () => {
    const { app } = await harness();
    expect((await establishAcme(app)).statusCode).toBe(201);
    await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify");
    await establishAcme(app, { legalName: "Acme Renamed Ltd" });
    const r = await post(app, KEYS.BUY, BUY, "/api/deals", deal("DEAL-RTB1-RESET", [qieLeg()]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(NOT_VERIFIED);
  });
});
