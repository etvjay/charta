import { describe, it, expect, beforeEach } from "vitest";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";
import { verifyMerkleProof } from "../src/crypto/merkle.js";
import { QiePassAdapter } from "../src/adapters/qiePassAdapter.js";
import { QiedexAdapter } from "../src/adapters/qiedexAdapter.js";

describe("Task 5: Verifiable Receipts, ISO 20022 XML/JSON, QIE Pass & QIEDEX", () => {
  const originator = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  const freight = Wallet.createRandom();

  const API_KEY_ORIG = "qie_live_orig_key_001";
  const API_KEY_SUP = "qie_live_sup_key_002";
  const API_KEY_FRT = "qie_live_frt_key_003";

  let app: Awaited<ReturnType<typeof buildApp>>;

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

  beforeEach(async () => {
    app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [API_KEY_ORIG]: { actorAddress: originator.address, qieId: "buyer.qie" },
        [API_KEY_SUP]: { actorAddress: supplier.address, qieId: "supplier.qie" },
        [API_KEY_FRT]: { actorAddress: freight.address, qieId: "freight.qie" },
      },
    });

    const createUrl = "/api/deals";
    const signBody1 = {
        dealId: "DEAL-2026-REC",
        expiresAt: Math.floor(Date.now() / 1000) + 86400,
        legs: [
          {
            legIndex: 0,
            title: "Supplier <Batch> & Co",
            actorAddress: supplier.address,
            actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
            observerAddresses: [],
            amountBaseUnits: "10000000000",
            approvalThreshold: 1,
            approverAddresses: [supplier.address],
            terms: { netPayout: "10000.00 QUSDC", internalMargin: "20%" },
            redactedFieldsForActor: ["internalMargin"],
            redactedFieldsForObserver: ["internalMargin"],
          },
          {
            legIndex: 1,
            title: "Freight Leg",
            actorAddress: freight.address,
            actorSpendingPubKey: freight.signingKey.compressedPublicKey,
            observerAddresses: [],
            amountBaseUnits: "5000000000",
            approvalThreshold: 1,
            approverAddresses: [freight.address],
            terms: { netPayout: "5000.00 QUSDC", internalMargin: "10%" },
            redactedFieldsForActor: ["internalMargin"],
            redactedFieldsForObserver: ["internalMargin"],
          },
        ],
      };
    const h = await signAuthHeaders(originator, API_KEY_ORIG, "POST", createUrl, signBody1);
    await app.inject({
      method: "POST",
      url: createUrl,
      headers: h,
      payload: signBody1,
    });
  });

  it("generates verifiable JSON receipt + ISO 20022 camt.054 XML scoped to authorized leg", async () => {
    const jsonUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=0";
    const hJson = await signAuthHeaders(supplier, API_KEY_SUP, "GET", jsonUrl);
    const resJson = await app.inject({ method: "GET", url: jsonUrl, headers: hJson });
    expect(resJson.statusCode).toBe(200);
    const receipt = resJson.json();
    expect(receipt.legIndex).toBe(0);
    expect(receipt.amountQusdc).toBe("10000.000000");
    expect(verifyMerkleProof(receipt.merkleLeaf, receipt.merkleProof, receipt.dealRoot)).toBe(true);
    expect(receipt.iso20022Summary.messageType).toBe("camt.054.001.08");

    const xmlUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=0&format=xml";
    const hXml = await signAuthHeaders(supplier, API_KEY_SUP, "GET", xmlUrl);
    const resXml = await app.inject({ method: "GET", url: xmlUrl, headers: hXml });
    expect(resXml.statusCode).toBe(200);
    expect(resXml.headers["content-type"]).toContain("application/xml");
    expect(resXml.body).toContain("<BkToCstmrDbtCdtNtfctn>");
    expect(resXml.body).toContain("Supplier &lt;Batch&gt; &amp; Co"); // XML-escaped
    expect(resXml.body).not.toContain("Freight Leg"); // XML scoped to leg 0 must not name the freight leg
  });

  it("blocks Party B (freight) from fetching Party A (supplier) receipt in JSON or XML (403)", async () => {
    const jsonUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=0";
    const hJson = await signAuthHeaders(freight, API_KEY_FRT, "GET", jsonUrl);
    expect((await app.inject({ method: "GET", url: jsonUrl, headers: hJson })).statusCode).toBe(403);

    const xmlUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=0&format=xml";
    const hXml = await signAuthHeaders(freight, API_KEY_FRT, "GET", xmlUrl);
    expect((await app.inject({ method: "GET", url: xmlUrl, headers: hXml })).statusCode).toBe(403);

    // RT-001: Originator gets REDACTED_FOR_ROLE for supplier's nullifier/commitment
    const origUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=0";
    const hOrig = await signAuthHeaders(originator, API_KEY_ORIG, "GET", origUrl);
    const origRes = await app.inject({ method: "GET", url: origUrl, headers: hOrig });
    expect(origRes.statusCode).toBe(200);
    expect(origRes.json().nullifier).toBe("REDACTED_FOR_ROLE");

    // RT-002: Empty legIndex query param returns 400 (not coerced to 0)
    const emptyLegUrl = "/api/deals/DEAL-2026-REC/receipt?legIndex=";
    const hEmpty = await signAuthHeaders(supplier, API_KEY_SUP, "GET", emptyLegUrl);
    expect((await app.inject({ method: "GET", url: emptyLegUrl, headers: hEmpty })).statusCode).toBe(400);

    // RT-003: /api/qiedex/quote requires dual-factor auth
    expect(
      (await app.inject({ method: "GET", url: "/api/qiedex/quote?tokenIn=QIE&tokenOut=0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5&amountIn=1000" })).statusCode
    ).toBe(401);
  });

  it("computes QIE Pass HMAC-SHA256 signature and rejects dual identifier/partnerUserRef", async () => {
    const adapter = new QiePassAdapter({
      baseUrl: "https://did-stapi.qie.digital/api/v1",
      publicKey: "pk_test_123",
      apiSecret: "sec_test_456",
    });

    const headers = adapter.buildHmacHeaders(1744531200000);
    expect(headers["X-Public-Key"]).toBe("pk_test_123");
    expect(headers["X-Timestamp"]).toBe("1744531200000");
    expect(headers["X-Signature"]).toMatch(/^[0-9a-f]{64}$/);

    await expect(
      adapter.createVerificationRequest({
        identifier: "supplier.qie",
        partnerUserRef: "user-123",
        requestedClaims: ["age_over_18"],
      })
    ).rejects.toThrow(/exactly one/i);
  });

  it("validates QIEDEX swap quote bounds and rejects >10% price impact without acceptHighImpact", async () => {
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          amountOut: "950000000",
          priceImpactPct: 12.5,
          router: "0x08cd2e72e156D8563B4351eb4065C262A9f553Ef",
        }),
        { status: 200 }
      );
    const dex = new QiedexAdapter("https://api.dex.qie.digital", mockFetch);

    await expect(
      dex.getQuote({
        tokenIn: "QIE",
        tokenOut: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        amountIn: "1000000000000000000000",
        acceptHighImpact: false,
      })
    ).rejects.toThrow(/price impact/i);

    const allowed = await dex.getQuote({
      tokenIn: "QIE",
      tokenOut: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
      amountIn: "1000000000000000000000",
      acceptHighImpact: true,
    });
    expect(allowed.amountOut).toBe("950000000");
  });
});
