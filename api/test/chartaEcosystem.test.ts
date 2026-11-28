import { describe, it, expect } from "vitest";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";
import { webhookTestConfig } from "./helpers/webhookTestConfig.js";
import { StaticQiePassAdapter } from "../src/adapters/qiePassAdapter.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";

async function signAuthHeaders(wallet: Wallet, apiKey: string, method: string, path: string, body?: unknown) {
  const timestamp = Date.now().toString();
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

describe("Charta Ecosystem: QIE ID Establishment, Compliance, REST & x402", () => {
  const orig = Wallet.createRandom();
  const sup = Wallet.createRandom();
  const blocked = Wallet.createRandom();

  const ORIG_KEY = "qie_live_eco_orig_001";
  const SUP_KEY = "qie_live_eco_sup_002";

  it("establishes .qie businesses, resolves actorQieId on deal creation, and supports RESTful deal lifecycle & webhooks", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "acme.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
      },
      ...webhookTestConfig(),
      verifierAddresses: [orig.address],
    });

    // Establish supplier.qie business profile
    const signBody1 = {
        qieId: "supplier.qie",
        legalName: "Supplier Precision GmbH",
        jurisdiction: "DE",
        spendingPubKey: sup.signingKey.publicKey,
      };
    const estH = await signAuthHeaders(sup, SUP_KEY, "POST", "/api/orgs/establish", signBody1);
    const estRes = await app.inject({
      method: "POST",
      url: "/api/orgs/establish",
      headers: estH,
      payload: signBody1,
    });
    expect(estRes.statusCode).toBe(201);
    expect(estRes.json().qieId).toBe("supplier.qie");

    // Payouts need an operator-verified QIE ID (RT-B-001). orig is the configured verifier.
    const verifyPath = "/api/qie-id/supplier.qie/verify";
    const verifyH = await signAuthHeaders(orig, ORIG_KEY, "POST", verifyPath);
    const verifyRes = await app.inject({ method: "POST", url: verifyPath, headers: verifyH });
    expect(verifyRes.statusCode).toBe(200);
    expect(typeof verifyRes.json().operatorVerifiedAt).toBe("string");

    // Public/auth lookup of supplier.qie
    const lookupH = await signAuthHeaders(orig, ORIG_KEY, "GET", "/api/qie-id/supplier.qie");
    const lookupRes = await app.inject({
      method: "GET",
      url: "/api/qie-id/supplier.qie",
      headers: lookupH,
    });
    expect(lookupRes.statusCode).toBe(200);
    expect(lookupRes.json().actorAddress).toBe(sup.address);

    // Create deal referencing actorQieId without passing actorAddress/actorSpendingPubKey manually
    const signBody2 = {
        dealId: "DEAL-QIEID-1",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Precision Parts",
            actorQieId: "supplier.qie",
            observerAddresses: [],
            amountBaseUnits: "2000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { po: "PO-QIE-1" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      };
    const createH = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody2);
    const createRes = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: createH,
      payload: signBody2,
    });
    expect(createRes.statusCode).toBe(201);

    // GET /api/deals/:id redacts totalAmountBaseUnits for supplier
    const getSupH = await signAuthHeaders(sup, SUP_KEY, "GET", "/api/deals/DEAL-QIEID-1");
    const getSupRes = await app.inject({
      method: "GET",
      url: "/api/deals/DEAL-QIEID-1",
      headers: getSupH,
    });
    expect(getSupRes.statusCode).toBe(200);
    expect(getSupRes.json().totalAmountBaseUnits).toBe("REDACTED");

    // Webhook list & delete
    const signBody3 = { url: "https://erp.example.com/hook", events: ["deal.funded"] };
    const whPostH = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/webhooks", signBody3);
    const whPost = await app.inject({
      method: "POST",
      url: "/api/webhooks",
      headers: whPostH,
      payload: signBody3,
    });
    const webhookId = (whPost.json() as { webhookId: string }).webhookId;

    const whListH = await signAuthHeaders(orig, ORIG_KEY, "GET", "/api/webhooks");
    const whList = await app.inject({ method: "GET", url: "/api/webhooks", headers: whListH });
    expect(whList.statusCode).toBe(200);
    expect(whList.json().webhooks.length).toBe(1);

    const whDelPath = `/api/webhooks/${webhookId}`;
    const whDelH = await signAuthHeaders(orig, ORIG_KEY, "DELETE", whDelPath);
    const whDel = await app.inject({ method: "DELETE", url: whDelPath, headers: whDelH });
    expect(whDel.statusCode).toBe(200);

    // Cancel DRAFT deal by originator
    const cancelPath = "/api/deals/DEAL-QIEID-1/cancel";
    const cancelH = await signAuthHeaders(orig, ORIG_KEY, "POST", cancelPath);
    const cancelRes = await app.inject({ method: "POST", url: cancelPath, headers: cancelH });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().status).toBe("CANCELLED");
  });

  it("enforces 4-layer compliance policy (denylist, Travel Rule, KYC threshold) and generates dossiers", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "acme.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
      },
      qiePassAdapter: new StaticQiePassAdapter([orig.address, sup.address]),
      compliancePolicy: {
        blockedAddresses: [blocked.address],
        requireKycAboveBaseUnits: "5000000",
        travelRuleThresholdBaseUnits: "1000000000",
      },
    });

    // Denylist hit -> 403
    const signBody4 = {
        dealId: "DEAL-DENY-1",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Blocked",
            actorAddress: blocked.address,
            actorSpendingPubKey: blocked.signingKey.publicKey,
            observerAddresses: [],
            amountBaseUnits: "1000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { po: "1" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      };
    const hBlocked = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody4);
    const rBlocked = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: hBlocked,
      payload: signBody4,
    });
    expect(rBlocked.statusCode).toBe(403);

    // Valid high-value deal triggering Travel Rule + KYC -> 201 + dossier
    const signBody5 = {
        dealId: "DEAL-COMP-1",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Bulk Shipment",
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            observerAddresses: [],
            amountBaseUnits: "1500000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { po: "PO-COMP-1" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      };
    const hOk = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody5);
    const rOk = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: hOk,
      payload: signBody5,
    });
    expect(rOk.statusCode).toBe(201);

    const reportPath = "/api/compliance/deals/DEAL-COMP-1/report";
    const repH = await signAuthHeaders(sup, SUP_KEY, "GET", reportPath);
    const repRes = await app.inject({ method: "GET", url: reportPath, headers: repH });
    expect(repRes.statusCode).toBe(200);
    expect(repRes.json().reportVersion).toBe("charta-compliance-v1");
    expect(repRes.json().totalAmountBaseUnits).toBe("REDACTED");
    expect(repRes.json().auditTrail.length).toBeGreaterThanOrEqual(2);
  });

  it("gates /api/x402/deals with HTTP 402 Payment Required and prevents payment replay", async () => {
    const payTo = Wallet.createRandom().address;
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      x402Config: {
        payTo,
        asset: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new StaticX402Verifier(),
      },
    });

    const payload = {
      dealId: "DEAL-X402-1",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      legs: [
        {
          legIndex: 0,
          title: "Agent Task",
          actorAddress: sup.address,
          actorSpendingPubKey: sup.signingKey.publicKey,
          observerAddresses: [],
          amountBaseUnits: "1000000",
          approvalThreshold: 1,
          approverAddresses: [orig.address],
          terms: { job: "inference" },
          redactedFieldsForActor: [],
          redactedFieldsForObserver: [],
        },
      ],
    };

    const r402 = await app.inject({ method: "POST", url: "/api/x402/deals", payload });
    expect(r402.statusCode).toBe(402);
    expect(typeof r402.headers["payment-required"]).toBe("string");

    const proof = Buffer.from(
      JSON.stringify({ payer: orig.address, txHash: "0x" + "ab".repeat(32), amountBaseUnits: "100000" }),
      "utf8"
    ).toString("base64");

    const r201 = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": proof },
      payload,
    });
    expect(r201.statusCode).toBe(201);
    expect(r201.json().x402PaymentRef).toBe("0x" + "ab".repeat(32));

    // Replay same paymentRef -> 402
    const rReplay = await app.inject({
      method: "POST",
      url: "/api/x402/deals",
      headers: { "x-payment": proof },
      payload: { ...payload, dealId: "DEAL-X402-2" },
    });
    expect(rReplay.statusCode).toBe(402);
  });
});
