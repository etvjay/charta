import { describe, it, expect, beforeEach } from "vitest";
import { Wallet, AbiCoder, keccak256, hexlify, randomBytes } from "ethers";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { DealService } from "../src/services/dealService.js";
import { computeLegLeaf } from "../src/crypto/merkle.js";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";
import type { CreateDealInput } from "../src/domain/types.js";
import { sealLegTerms, openSealedTerms } from "../../sdk/src/seal.js";

const originator = Wallet.createRandom();
const actor = Wallet.createRandom();
const observer = Wallet.createRandom();
const approver = Wallet.createRandom();
const outsider = Wallet.createRandom();
const ids = (w: Wallet) => ({ actorAddress: w.address, qieId: "x.qie" });
const noteKeys = Object.fromEntries(
  [originator, actor, observer, approver].map((w) => [w.address.toLowerCase(), w.signingKey.compressedPublicKey])
);

const TERMS = {
  netPayout: "SECRET-PAYOUT-9911",
  unitPrice: "SECRET-PRICE-7733",
  internalMargin: "SECRET-MARGIN-5522",
};
const TITLE = "SECRET-TITLE-Turbine Blades";
const DEAL_ID = "DEAL-SEALED-1";

async function sealedInput(): Promise<CreateDealInput> {
  const sealedTerms = await sealLegTerms({
    dealId: DEAL_ID,
    legIndex: 0,
    originator: originator.address,
    actor: actor.address,
    observers: [observer.address],
    approvers: [approver.address],
    title: TITLE,
    terms: TERMS,
    redactedFieldsForActor: ["internalMargin"],
    redactedFieldsForObserver: ["unitPrice", "internalMargin"],
    noteKeys,
  });
  return {
    dealId: DEAL_ID,
    expiresAt: Math.floor(Date.now() / 1000) + 86400,
    legs: [
      {
        legIndex: 0,
        title: "sealed",
        actorAddress: actor.address,
        actorSpendingPubKey: actor.signingKey.compressedPublicKey,
        observerAddresses: [observer.address],
        amountBaseUnits: "1000000",
        approvalThreshold: 1,
        approverAddresses: [approver.address],
        terms: {},
        sealedTerms,
        redactedFieldsForActor: ["internalMargin"],
        redactedFieldsForObserver: ["unitPrice", "internalMargin"],
      },
    ],
  };
}

describe("sealed deal terms (service)", () => {
  let db: DbClient;
  let svc: DealService;
  beforeEach(async () => {
    db = await createDbClient(await testDbConfig());
    await runMigrations(db);
    svc = new DealService(db);
  });

  it("stores no plaintext anywhere in the database", async () => {
    await svc.createDeal(await sealedInput(), ids(originator));
    const dump = JSON.stringify({
      deals: await db.query("SELECT * FROM deals"),
      legs: await db.query("SELECT * FROM deal_legs"),
      idem: await db.query("SELECT * FROM idempotency_keys"),
      audit: await db.query("SELECT * FROM audit_events"),
    });
    for (const secret of [...Object.values(TERMS), TITLE, "Turbine"]) {
      expect(dump).not.toContain(secret);
    }
    expect(dump).toContain("sealedTerms");
  });

  it("returns only the caller's groups and own wrap, and each role decrypts its share", async () => {
    await svc.createDeal(await sealedInput(), ids(originator));
    const expectTerms: Array<[Wallet, Record<string, string>, number]> = [
      [originator, TERMS, 3],
      [actor, { netPayout: TERMS.netPayout, unitPrice: TERMS.unitPrice }, 2],
      [observer, { netPayout: TERMS.netPayout }, 1],
      [approver, { netPayout: TERMS.netPayout }, 1],
    ];
    for (const [w, terms, groupCount] of expectTerms) {
      const view = await svc.getScopedView(DEAL_ID, ids(w));
      const leg = view.legs[0];
      expect(leg.title).toBe("sealed");
      expect(leg.terms).toEqual({});
      expect(leg.sealedTerms!.groups).toHaveLength(groupCount);
      for (const g of leg.sealedTerms!.groups) {
        expect(g.wraps).toHaveLength(1);
        expect(g.wraps[0].to).toBe(w.address.toLowerCase());
      }
      const opened = await openSealedTerms(leg.sealedTerms!, {
        dealId: DEAL_ID,
        legIndex: 0,
        address: w.address,
        noteKeyPrivateKey: w.privateKey,
      });
      expect(opened.title).toBe(TITLE);
      expect(opened.terms).toEqual(terms);
    }
  });

  it("gives a role with no wraps zero groups and an outsider a 404", async () => {
    const input = await sealedInput();
    input.legs[0].sealedTerms!.groups.forEach((g) => (g.wraps = g.wraps.filter((w) => w.to !== observer.address.toLowerCase())));
    await svc.createDeal(input, ids(originator));
    const view = await svc.getScopedView(DEAL_ID, ids(observer));
    expect(view.legs[0].sealedTerms).toEqual({ v: 1, groups: [] });
    await expect(svc.getScopedView(DEAL_ID, ids(outsider))).rejects.toMatchObject({ statusCode: 404 });
  });

  it("commits the leaf to the ciphertext", async () => {
    const a = await sealedInput();
    await svc.createDeal(a, ids(originator));
    const stored = (await svc.getAllStoredLegs(DEAL_ID))[0];
    const legacy = computeLegLeaf(
      (await svc.getDealRecord(DEAL_ID)).dealIdBytes32,
      0,
      stored.stealthEnvelope.commitment,
      1000000n
    );
    expect(stored.merkleLeaf).not.toBe(legacy);
  });

  it("receipts for sealed legs do not leak or crash", async () => {
    const { ReceiptService } = await import("../src/services/receiptService.js");
    await svc.createDeal(await sealedInput(), ids(originator));
    const r = await new ReceiptService(svc).generateScopedReceipt(DEAL_ID, 0, ids(observer));
    const all = JSON.stringify(r);
    for (const secret of [...Object.values(TERMS), TITLE]) expect(all).not.toContain(secret);
  });

  it("rejects sealedTerms with non-empty terms or an oversize title", async () => {
    const bad = await sealedInput();
    bad.legs[0].terms = { a: "b" };
    await expect(svc.createDeal(bad, ids(originator))).rejects.toMatchObject({ statusCode: 400 });
    const longTitle = await sealedInput();
    longTitle.legs[0].title = "x".repeat(201);
    await expect(svc.createDeal(longTitle, ids(originator))).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("legacy plaintext deals", () => {
  it("keep the original leaf formula byte for byte", () => {
    const dealIdBytes32 = keccak256("0x1234");
    const commitment = keccak256("0x5678");
    const original = keccak256(
      AbiCoder.defaultAbiCoder().encode(
        ["bytes32", "uint8", "bytes32", "uint256"],
        [dealIdBytes32, 3, commitment, 123456789n]
      )
    );
    expect(computeLegLeaf(dealIdBytes32, 3, commitment, 123456789n)).toBe(original);
    expect(computeLegLeaf(dealIdBytes32, 3, commitment, 123456789n, keccak256("0x99"))).not.toBe(original);
  });

  it("create and view with plaintext terms and no sealedTerms key", async () => {
    const db = await createDbClient(await testDbConfig());
    await runMigrations(db);
    const svc = new DealService(db);
    const input = await sealedInput();
    delete input.legs[0].sealedTerms;
    input.legs[0].title = "Plain";
    input.legs[0].terms = { netPayout: "1", internalMargin: "2" };
    await svc.createDeal(input, ids(originator));
    const view = await svc.getScopedView(DEAL_ID, ids(actor));
    expect(view.legs[0].terms).toEqual({ netPayout: "1" });
    expect(view.legs[0].title).toBe("Plain");
    expect("sealedTerms" in view.legs[0]).toBe(false);
  });
});

describe("sealed terms (route)", () => {
  const KEY = "qie_live_sealed_key";
  async function post(body: unknown) {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: { [KEY]: { actorAddress: originator.address, qieId: "buyer.qie" } },
    });
    const timestamp = Date.now().toString();
    const nonce = hexlify(randomBytes(8));
    const signature = await originator.signMessage(authMessage("POST", "/api/deals", timestamp, nonce, serializeBody(body)));
    return app.inject({
      method: "POST",
      url: "/api/deals",
      headers: {
        "x-api-key": KEY,
        "x-wallet-address": originator.address,
        "x-wallet-signature": signature,
        "x-auth-timestamp": timestamp,
        "x-auth-nonce": nonce,
      },
      payload: body as object,
    });
  }

  it("accepts a sealed deal", async () => {
    expect((await post(await sealedInput())).statusCode).toBe(201);
  });

  it("rejects non-empty terms next to sealedTerms", async () => {
    const bad = await sealedInput();
    bad.legs[0].terms = { leak: "x" };
    expect((await post(bad)).statusCode).toBe(400);
  });

  it("rejects too many groups, non-hex ct and oversize ct", async () => {
    const many = await sealedInput();
    const g = many.legs[0].sealedTerms!.groups[0];
    many.legs[0].sealedTerms!.groups = Array.from({ length: 33 }, (_, i) => ({ ...g, id: "g" + i }));
    expect((await post(many)).statusCode).toBe(400);

    const nonHex = await sealedInput();
    nonHex.legs[0].sealedTerms!.groups[0].ct = "0xzz";
    expect((await post(nonHex)).statusCode).toBe(400);

    const big = await sealedInput();
    big.legs[0].sealedTerms!.groups[0].ct = "0x" + "ab".repeat(40_000);
    expect((await post(big)).statusCode).toBe(400);
  });
});
