import { describe, it, expect, beforeEach } from "vitest";
import { Wallet, randomBytes, hexlify, SigningKey, computeAddress, keccak256 } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";

describe("Task 4: Business API Scoped Views, Field Redaction, Stealth & Idempotency", () => {
  const originator = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  const freight = Wallet.createRandom();
  const observer = Wallet.createRandom();
  const outsider = Wallet.createRandom();

  const API_KEY_ORIG = "qie_live_orig_key_001";
  const API_KEY_SUP = "qie_live_sup_key_002";
  const API_KEY_FRT = "qie_live_frt_key_003";
  const API_KEY_OBS = "qie_live_obs_key_004";
  const API_KEY_OUT = "qie_live_out_key_005";

  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [API_KEY_ORIG]: { actorAddress: originator.address, qieId: "buyer.qie" },
        [API_KEY_SUP]: { actorAddress: supplier.address, qieId: "supplier.qie" },
        [API_KEY_FRT]: { actorAddress: freight.address, qieId: "freight.qie" },
        [API_KEY_OBS]: { actorAddress: observer.address, qieId: "auditor.qie" },
        [API_KEY_OUT]: { actorAddress: outsider.address, qieId: "outsider.qie" },
      },
    });
  });

  async function signAuthHeaders(wallet: Wallet, apiKey: string, method: string, path: string, body?: unknown, timestampOverride?: string) {
    const timestamp = timestampOverride ?? Date.now().toString();
    const nonce = hexlify(randomBytes(8));
    const signature = await wallet.signMessage(authMessage(method, path, timestamp, nonce, serializeBody(body)));
    return {
      "x-api-key": apiKey,
      "x-wallet-address": wallet.address,
      "x-wallet-signature": signature,
      "x-auth-timestamp": timestamp,
      "x-auth-nonce": nonce,
    };
  }

  function sampleDealPayload() {
    return {
      dealId: "DEAL-2026-ALPHA",
      expiresAt: Math.floor(Date.now() / 1000) + 86400 * 7,
      legs: [
        {
          legIndex: 0,
          title: "Primary Component Supply",
          actorAddress: supplier.address,
          actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
          observerAddresses: [observer.address],
          amountBaseUnits: "10000000000", // 10,000 QUSDC (6 decimals)
          approvalThreshold: 1,
          approverAddresses: [supplier.address],
          terms: {
            netPayout: "10000.00 QUSDC",
            unitPrice: "100.00 QUSDC",
            internalMargin: "18.5%",
            deliveryPort: "Rotterdam",
          },
          redactedFieldsForActor: ["internalMargin"],
          redactedFieldsForObserver: ["unitPrice", "internalMargin"],
        },
        {
          legIndex: 1,
          title: "Ocean Freight & Customs",
          actorAddress: freight.address,
          actorSpendingPubKey: freight.signingKey.compressedPublicKey,
          observerAddresses: [],
          amountBaseUnits: "5000000000", // 5,000 QUSDC (6 decimals)
          approvalThreshold: 2,
          approverAddresses: [freight.address, originator.address],
          terms: {
            netPayout: "5000.00 QUSDC",
            unitPrice: "5000.00 QUSDC",
            internalMargin: "12.0%",
            deliveryPort: "Rotterdam",
          },
          redactedFieldsForActor: ["internalMargin", "unitPrice"],
          redactedFieldsForObserver: ["internalMargin", "unitPrice"],
        },
      ],
    };
  }

  it("enforces dual-factor auth, rejects expired timestamps and nonce replays (401)", async () => {
    const resNoAuth = await app.inject({
      method: "POST",
      url: "/api/deals",
      payload: sampleDealPayload(),
    });
    expect(resNoAuth.statusCode).toBe(401);

    const signBody1 = sampleDealPayload();
    const badHeaders = await signAuthHeaders(outsider, API_KEY_ORIG, "POST", "/api/deals", signBody1);
    const resMismatch = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: badHeaders,
      payload: signBody1,
    });
    expect(resMismatch.statusCode).toBe(401);

    const staleTs = (Date.now() - 10 * 60 * 1000).toString();
    const expiredBody = sampleDealPayload();
    const expiredHeaders = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", expiredBody, staleTs);
    const resExpired = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: expiredHeaders,
      payload: expiredBody,
    });
    expect(resExpired.statusCode).toBe(401);

    // Nonce replay check (RT-004)
    const signBody2 = sampleDealPayload();
    const validHeaders = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", signBody2);
    const first = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...validHeaders, "idempotency-key": "idem-nonce-1" },
      payload: signBody2,
    });
    expect(first.statusCode).toBe(201);

    const replay = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...validHeaders, "idempotency-key": "idem-nonce-2" },
      payload: sampleDealPayload(),
    });
    expect(replay.statusCode).toBe(401);
  });

  it("projects only authorized legs, strips redacted fields, and derives non-custodial stealth address", async () => {
    const signBody3 = sampleDealPayload();
    const createHeaders = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", signBody3);
    const created = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...createHeaders, "idempotency-key": "idem-001" },
      payload: signBody3,
    });
    expect(created.statusCode).toBe(201);

    // Supplier view: leg 0 only, internalMargin stripped, non-custodial stealth address recoverable by supplier
    const supHeaders = await signAuthHeaders(supplier, API_KEY_SUP, "GET", "/api/deals/DEAL-2026-ALPHA/view");
    const supView = await app.inject({
      method: "GET",
      url: "/api/deals/DEAL-2026-ALPHA/view",
      headers: supHeaders,
    });
    expect(supView.statusCode).toBe(200);
    const supBody = supView.json();
    expect(supBody.legs).toHaveLength(1);
    expect(supBody.legs[0].legIndex).toBe(0);
    expect(supBody.legs[0].terms.internalMargin).toBeUndefined();

    // Verify supplier can derive the exact same stealthAddress from their private key + ephemeralPubKey (RT-002)
    const SECP256K1_N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
    const shared = supplier.signingKey.computeSharedSecret(supBody.legs[0].stealthEnvelope.ephemeralPubKey);
    const tweakScalar = (BigInt(keccak256(shared)) % (SECP256K1_N - 1n)) + 1n;
    const stealthPriv = (BigInt(supplier.privateKey) + tweakScalar) % SECP256K1_N;
    const recoveredStealthAddr = computeAddress(new SigningKey(`0x${stealthPriv.toString(16).padStart(64, "0")}`).publicKey);
    expect(recoveredStealthAddr.toLowerCase()).toBe(supBody.legs[0].stealthEnvelope.stealthAddress.toLowerCase());

    // Observer view: leg 0 only, NO stealthEnvelope, both unitPrice and internalMargin stripped (RT-005)
    const obsHeaders = await signAuthHeaders(observer, API_KEY_OBS, "GET", "/api/deals/DEAL-2026-ALPHA/view");
    const obsView = await app.inject({
      method: "GET",
      url: "/api/deals/DEAL-2026-ALPHA/view",
      headers: obsHeaders,
    });
    expect(obsView.statusCode).toBe(200);
    const obsBody = obsView.json();
    expect(obsBody.legs).toHaveLength(1);
    expect(obsBody.legs[0].role).toBe("OBSERVER");
    expect(obsBody.legs[0].stealthEnvelope).toBeUndefined();
    expect(obsBody.legs[0].terms.unitPrice).toBeUndefined();
    expect(obsBody.legs[0].terms.internalMargin).toBeUndefined();
  });

  it("rejects unauthorized outsider with 404, the same as a missing deal", async () => {
    const signBody4 = sampleDealPayload();
    const createHeaders = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", signBody4);
    await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...createHeaders, "idempotency-key": "idem-002" },
      payload: signBody4,
    });

    const outHeaders = await signAuthHeaders(outsider, API_KEY_OUT, "GET", "/api/deals/DEAL-2026-ALPHA/view");
    const res = await app.inject({
      method: "GET",
      url: "/api/deals/DEAL-2026-ALPHA/view",
      headers: outHeaders,
    });
    expect(res.statusCode).toBe(404);
  });

  it("enforces 6-decimal QUSDC integers (rejects decimals, 1e18 strings) and rejects duplicate legIndex (400) / dealId (409)", async () => {
    const badDecimal = sampleDealPayload();
    badDecimal.legs[0].amountBaseUnits = "100.50";
    const h1 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", badDecimal);
    expect((await app.inject({ method: "POST", url: "/api/deals", headers: h1, payload: badDecimal})).statusCode).toBe(400);

    const bad1e18 = sampleDealPayload();
    bad1e18.legs[0].amountBaseUnits = "1000000000000000000"; // 19 digits > 15-digit 6-decimal cap
    const h2 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", bad1e18);
    expect((await app.inject({ method: "POST", url: "/api/deals", headers: h2, payload: bad1e18})).statusCode).toBe(400);

    const dupLeg = sampleDealPayload();
    dupLeg.legs[1].legIndex = 0; // duplicate legIndex (RT-003)
    const h3 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", dupLeg);
    expect((await app.inject({ method: "POST", url: "/api/deals", headers: h3, payload: dupLeg})).statusCode).toBe(400);

    const signBody5 = sampleDealPayload();
    const h4 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", signBody5);
    expect((await app.inject({ method: "POST", url: "/api/deals", headers: h4, payload: signBody5})).statusCode).toBe(201);

    const signBody6 = sampleDealPayload();
    const h5 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", signBody6);
    expect((await app.inject({ method: "POST", url: "/api/deals", headers: h5, payload: signBody6})).statusCode).toBe(409);
  });

  it("scopes idempotency keys per caller, returns cached deal on retry, and 422 on payload mismatch", async () => {
    const payload = sampleDealPayload();
    const h1 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", payload);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...h1, "idempotency-key": "shared-idem-key" },
      payload,
    });
    expect(r1.statusCode).toBe(201);

    // Same caller, same key, same payload -> 200 cached
    const h2 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", payload);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...h2, "idempotency-key": "shared-idem-key" },
      payload,
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().dealRoot).toBe(r1.json().dealRoot);

    // Different caller using the SAME idempotency key does NOT collide or leak originator's deal (RT-001)
    const otherPayload = sampleDealPayload();
    otherPayload.dealId = "DEAL-2026-BETA";
    const hOther = await signAuthHeaders(supplier, API_KEY_SUP, "POST", "/api/deals", otherPayload);
    const rOther = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...hOther, "idempotency-key": "shared-idem-key" },
      payload: otherPayload,
    });
    expect(rOther.statusCode).toBe(201);
    expect(rOther.json().dealId).toBe("DEAL-2026-BETA");

    // Same caller, same key, different payload -> 422
    const modified = sampleDealPayload();
    modified.legs[0].amountBaseUnits = "999999";
    const h3 = await signAuthHeaders(originator, API_KEY_ORIG, "POST", "/api/deals", modified);
    const r3 = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...h3, "idempotency-key": "shared-idem-key" },
      payload: modified,
    });
    expect(r3.statusCode).toBe(422);
  });
});
