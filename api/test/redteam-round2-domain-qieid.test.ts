import { describe, it, expect, afterEach, vi } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { QieIdService } from "../src/services/qieIdService.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

type App = Awaited<ReturnType<typeof buildApp>>;

const SQ = Wallet.createRandom();
const OTH = Wallet.createRandom();
const VER = Wallet.createRandom();
const VER2 = Wallet.createRandom();
const KEYS = {
  SQ: "qie_live_r2qid_sq_01",
  OTH: "qie_live_r2qid_oth_01",
  VER: "qie_live_r2qid_ver_01",
  VER2: "qie_live_r2qid_ver2_01",
};

const openDbs: DbClient[] = [];

async function harness(extra: Record<string, unknown> = {}) {
  const db = await createDbClient(await testDbConfig());
  openDbs.push(db);
  const app = await buildApp({
    db,
    apiKeys: {
      [KEYS.SQ]: { actorAddress: SQ.address, qieId: "squatter.qie" },
      [KEYS.OTH]: { actorAddress: OTH.address, qieId: "other.qie" },
      [KEYS.VER]: { actorAddress: VER.address, qieId: "verifier.qie" },
      [KEYS.VER2]: { actorAddress: VER2.address, qieId: "verifier2.qie" },
    },
    verifierAddresses: [VER.address, VER2.address],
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
  return { qieId, legalName: "Race Corp Ltd", jurisdiction: "SG", spendingPubKey, ...overrides };
}

function qieLeg(overrides: Record<string, unknown> = {}) {
  return {
    legIndex: 0,
    title: "Supply",
    actorQieId: "acme.qie",
    observerAddresses: [],
    amountBaseUnits: "1000000",
    approvalThreshold: 1,
    approverAddresses: [OTH.address],
    terms: { po: "PO-R2" },
    redactedFieldsForActor: [],
    redactedFieldsForObserver: [],
    ...overrides,
  };
}

function deal(dealId: string, legs: unknown[]) {
  return { dealId, expiresAt: Math.floor(Date.now() / 1000) + 3600, legs };
}

describe("Round 2 QIE ID B1: first-time establish race", () => {
  it("20 rounds of concurrent first establish from two addresses: exactly one 201 and one 409, and the first caller keeps the row", async () => {
    const { db, app } = await harness();
    // Gate the existence read: while armed, each establish waits until both calls have read, so both see
    // "no profile" before either writes. Reads after the writes are not gated.
    let armed = false;
    let waiting: Array<() => void> = [];
    const original = QieIdService.prototype.resolveQieId;
    vi.spyOn(QieIdService.prototype, "resolveQieId").mockImplementation(async function (this: QieIdService, qieId: string) {
      if (armed) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          if (waiting.length === 2) {
            armed = false;
            const release = waiting;
            waiting = [];
            release.forEach((fn) => fn());
          }
        });
      }
      return original.call(this, qieId);
    });
    for (let i = 0; i < 20; i++) {
      const name = `racer${i}.qie`;
      armed = true;
      const [r1, r2] = await Promise.all([
        post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody(name, SQ.signingKey.publicKey)),
        post(app, KEYS.OTH, OTH, "/api/orgs/establish", establishBody(name, OTH.signingKey.publicKey)),
      ]);
      expect([r1.statusCode, r2.statusCode].sort(), `round ${i}`).toEqual([201, 409]);

      const winner = r1.statusCode === 201 ? SQ : OTH;
      const loserRes = r1.statusCode === 201 ? r2 : r1;
      expect(loserRes.json().error).toBe(`QIE ID ${name} is already bound to another address`);

      const row = await db.get<{ actor_address: string; spending_pub_key: string }>(
        "SELECT actor_address, spending_pub_key FROM qie_businesses WHERE qie_id = ?",
        [name]
      );
      expect(row!.actor_address.toLowerCase(), `round ${i} actor`).toBe(winner.address.toLowerCase());
      expect(row!.spending_pub_key.toLowerCase(), `round ${i} key`).toBe(winner.signingKey.publicKey.toLowerCase());
    }
  });

  it("a sequential re-establish by the same actor still succeeds and updates the legal name", async () => {
    const { app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    const again = await post(
      app,
      KEYS.SQ,
      SQ,
      "/api/orgs/establish",
      establishBody("acme.qie", SQ.signingKey.publicKey, { legalName: "Acme Renamed Ltd" })
    );
    expect(again.statusCode).toBe(201);
    expect(again.json().legalName).toBe("Acme Renamed Ltd");
    expect(again.json().actorAddress.toLowerCase()).toBe(SQ.address.toLowerCase());
  });

  it("a different address still gets 409 on a sequential establish of a bound name", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    const other = await post(app, KEYS.OTH, OTH, "/api/orgs/establish", establishBody("acme.qie", OTH.signingKey.publicKey));
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe("QIE ID acme.qie is already bound to another address");
    const row = await db.get<{ spending_pub_key: string }>("SELECT spending_pub_key FROM qie_businesses WHERE qie_id = ?", ["acme.qie"]);
    expect(row!.spending_pub_key.toLowerCase()).toBe(SQ.signingKey.publicKey.toLowerCase());
  });
});

describe("Round 2 QIE ID B2: actorQieId legs need an established, operator-verified ID", () => {
  it("a verified ID with an explicit actorAddress that does not match the registration is rejected (400)", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).statusCode).toBe(200);
    const leg = qieLeg({ actorAddress: OTH.address, actorSpendingPubKey: SQ.signingKey.publicKey });
    const r = await post(app, KEYS.OTH, OTH, "/api/deals", deal("DEAL-R2-MISMATCH", [leg]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("Leg 0 actorAddress does not match registered acme.qie");
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-R2-MISMATCH"])).toBeUndefined();
  });

  it("a verified ID with an explicit spendingPubKey that does not match the registration is rejected (400)", async () => {
    const { app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).statusCode).toBe(200);
    const leg = qieLeg({ actorAddress: SQ.address, actorSpendingPubKey: OTH.signingKey.publicKey });
    const r = await post(app, KEYS.OTH, OTH, "/api/deals", deal("DEAL-R2-KEYMISMATCH", [leg]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("Leg 0 actorSpendingPubKey does not match registered acme.qie");
  });

  it("an established but unverified ID is rejected with the new message even with explicit matching values", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    const leg = qieLeg({ actorAddress: SQ.address, actorSpendingPubKey: SQ.signingKey.publicKey });
    const r = await post(app, KEYS.OTH, OTH, "/api/deals", deal("DEAL-R2-UNVER", [leg]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("QIE ID acme.qie is not established and operator-verified");
    expect(await db.get("SELECT deal_id FROM deals WHERE deal_id = ?", ["DEAL-R2-UNVER"])).toBeUndefined();
  });
});

describe("Round 2 QIE ID B3: a verifier cannot verify its own QIE ID", () => {
  it("a verifier that established its own ID gets 403 and the ID stays unverified", async () => {
    const { db, app } = await harness();
    expect((await post(app, KEYS.VER, VER, "/api/orgs/establish", establishBody("selfver.qie", VER.signingKey.publicKey))).statusCode).toBe(201);
    const r = await post(app, KEYS.VER, VER, "/api/qie-id/selfver.qie/verify");
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("Verifiers cannot verify their own QIE ID");
    const look = await get(app, KEYS.OTH, OTH, "/api/qie-id/selfver.qie");
    expect(look.json().operatorVerifiedAt).toBeNull();
    expect(await db.get("SELECT actor_address FROM audit_events WHERE deal_id = ? AND action = 'BUSINESS_VERIFIED'", ["org:selfver.qie"])).toBeUndefined();
  });

  it("a different verifier can verify that ID (200)", async () => {
    const { app } = await harness();
    expect((await post(app, KEYS.VER, VER, "/api/orgs/establish", establishBody("selfver.qie", VER.signingKey.publicKey))).statusCode).toBe(201);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/selfver.qie/verify")).statusCode).toBe(403);
    const r = await post(app, KEYS.VER2, VER2, "/api/qie-id/selfver.qie/verify");
    expect(r.statusCode).toBe(200);
    expect(typeof r.json().operatorVerifiedAt).toBe("string");
  });

  it("a verifier can still verify an ID that another address established (200)", async () => {
    const { app } = await harness();
    expect((await post(app, KEYS.SQ, SQ, "/api/orgs/establish", establishBody("acme.qie", SQ.signingKey.publicKey))).statusCode).toBe(201);
    expect((await post(app, KEYS.VER, VER, "/api/qie-id/acme.qie/verify")).statusCode).toBe(200);
  });
});
