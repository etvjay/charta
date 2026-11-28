import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHmac } from "node:crypto";
import { Wallet, computeAddress } from "ethers";
import { buildApp } from "../../api/src/app.js";
import { QiedexAdapter } from "../../api/src/adapters/qiedexAdapter.js";
import { webhookTestConfig } from "../../api/test/helpers/webhookTestConfig.js";
import type { ChainSyncService } from "../../api/src/services/chainSyncService.js";
import { StaticX402Verifier } from "../../api/src/middleware/x402.js";
import {
  ChartaClient,
  QieDealClient,
  QieApiError,
  deriveStealthPrivateKey,
  encryptEnvelope,
  decryptEnvelope,
  verifyMerkleProof,
  verifyWebhookSignature,
  createDealWithX402,
  computeDealId,
  randomDealSalt,
} from "../src/index.js";

describe("@qie/scoped-deal-sdk End-to-End Integration", () => {
  const orig = Wallet.createRandom();
  const sup = Wallet.createRandom();
  const obs = Wallet.createRandom();

  const ORIG_KEY = "qie_live_sdk_orig_001";
  const SUP_KEY = "qie_live_sdk_sup_002";

  let app: Awaited<ReturnType<typeof buildApp>>;
  let baseUrl: string;
  let joinSplitRelayCalls = 0;

  beforeAll(async () => {
    app = await buildApp({
      ...webhookTestConfig(),
      dbPath: ":memory:",
      verifierAddresses: [orig.address],
      // Fake upstream, so the QIEDEX quote test makes no outbound call.
      qiedexAdapter: new QiedexAdapter("https://qiedex.test", async () =>
        new Response(JSON.stringify({ amountOut: "987654", priceImpactPct: "0.12", router: "0x" + "11".repeat(20) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      ),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
      },
      relayerAdapter: {
        async relayClaimToStealth() {
          return { txHash: "0x" + "aa".repeat(32) };
        },
        async relayJoinSplit() {
          joinSplitRelayCalls += 1;
          return { txHash: "0x" + "bb".repeat(32) };
        },
      },
      x402Config: {
        payTo: orig.address,
        asset: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new StaticX402Verifier(),
      },
    });
    const addr = await app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = addr;
  });

  afterAll(async () => {
    await app.close();
  });

  it("creates a deal with E2EE encryptedTermsBlob, fetches scoped view, verifies Merkle proof, and derives stealth key", async () => {
    const origClient = new QieDealClient({ baseUrl, apiKey: ORIG_KEY, signer: orig });
    const supClient = new QieDealClient({ baseUrl, apiKey: SUP_KEY, signer: sup });

    const secretTerms = JSON.stringify({ unitPrice: "420.00", bankRef: "SWIFT-99" });
    const encryptedBlob = encryptEnvelope(sup.signingKey.publicKey, secretTerms);

    const dealSalt = randomDealSalt();
    const dealIdBytes32 = computeDealId(orig.address, dealSalt);
    const created = await origClient.createDeal(
      {
        dealId: "SDK-DEAL-001",
        dealSalt,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Precision Components",
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            observerAddresses: [obs.address],
            amountBaseUnits: "42000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { incoterms: "FOB", po: "PO-SDK-1" },
            encryptedTermsBlob: encryptedBlob,
            redactedFieldsForActor: [],
            redactedFieldsForObserver: ["po"],
          },
        ],
      },
      "idem-sdk-001"
    );

    expect(created.dealId).toBe("SDK-DEAL-001");
    expect(created.dealSalt).toBe(dealSalt);
    expect(created.dealIdBytes32).toBe(dealIdBytes32);
    const dealRoot = String(created.dealRoot);

    const list = await supClient.listDeals({ status: "DRAFT", limit: 10, offset: 0 });
    expect(list.total).toBe(1);

    const view = (await supClient.getScopedView("SDK-DEAL-001")) as {
      legs: Array<{
        merkleLeaf: string;
        merkleProof: string[];
        encryptedTermsBlob: string;
        stealthEnvelope: { stealthAddress: string; ephemeralPubKey: string; nullifier: string };
      }>;
    };
    const leg = view.legs[0];

    // Decrypt client-side E2EE terms
    const decrypted = decryptEnvelope(sup.signingKey.privateKey, leg.encryptedTermsBlob);
    expect(decrypted).toBe(secretTerms);

    // Verify Merkle proof
    expect(verifyMerkleProof(leg.merkleLeaf, leg.merkleProof, dealRoot)).toBe(true);

    // Derive stealth private key & confirm address matches stealthAddress
    const stealthPriv = deriveStealthPrivateKey(
      sup.signingKey.privateKey,
      leg.stealthEnvelope.ephemeralPubKey
    );
    expect(computeAddress(stealthPriv).toLowerCase()).toBe(
      leg.stealthEnvelope.stealthAddress.toLowerCase()
    );

    // Settle leg 0 via ChainSyncService before fetching verifiable receipt
    const syncSvc = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
    await syncSvc.applyEventBatch({
      toBlock: 200,
      dealFunded: [{ dealIdBytes32: dealIdBytes32, txHash: "0x" + "11".repeat(32) }],
      transferApproved: [],
      noteSpent: [
        {
          dealIdBytes32: dealIdBytes32,
          legIndex: 0,
          nullifier: leg.stealthEnvelope.nullifier,
          txHash: "0x" + "33".repeat(32),
        },
      ],
      encryptedNotes: [],
      dealRefunded: [],
    });

    // Fetch receipt JSON and ISO 20022 camt.054 XML
    const receipt = await supClient.getReceipt("SDK-DEAL-001", 0);
    expect(receipt.dealId).toBe("SDK-DEAL-001");
    const xml = await supClient.getReceiptCamt054Xml("SDK-DEAL-001", 0);
    expect(xml).toContain("camt.054");

    // Fetch OpenAPI spec
    const spec = await origClient.getOpenApiSpec();
    expect(spec.openapi).toBe("3.1.0");

    // Relay claim & JoinSplit via SDK
    const claimTx = await supClient.relayClaim("SDK-DEAL-001", {
      legIndex: 0,
      stealthAddress: leg.stealthEnvelope.stealthAddress,
      amountBaseUnits: "42000000",
      salt: "0x" + "44".repeat(32),
      deadline: Math.floor(Date.now() / 1000) + 600,
      signature: "0x" + "55".repeat(65),
    });
    expect(claimTx.txHash).toBe("0x" + "aa".repeat(32));

    // JoinSplit relay is disabled: API-created legs use keccak commitments, which the circuit cannot verify.
    // The API refuses with 409 before it calls the relayer.
    await expect(
      supClient.relayJoinSplit("SDK-DEAL-001", {
        legIndex: 0,
        inCommitment: "0x" + "11".repeat(32),
        inNullifier: leg.stealthEnvelope.nullifier,
        outCommitments: ["0x" + "66".repeat(32), "0x" + "77".repeat(32)],
        encryptedNotes: ["0xaa", "0xbb"],
        proof: "0x" + "12".repeat(64),
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(joinSplitRelayCalls).toBe(0);

    // QIEDEX quote, org keys, webhooks & pain.001 via SDK
    const quote = await origClient.getQiedexQuote({
      tokenIn: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
      tokenOut: "0x0087904D95BEe9E5F24dc8852804b547981A9139",
      amountIn: "1000000",
    });
    expect(quote.amountOut).toBe("987654");
    expect(quote).not.toHaveProperty("tokenIn");

    // D-5: a key may only carry a QIE ID that is established and bound to the caller.
    await origClient.establishBusiness({
      qieId: "buyer.qie",
      legalName: "Buyer Corp",
      jurisdiction: "US",
      spendingPubKey: orig.signingKey.publicKey,
    });
    const issuedKey = await origClient.issueApiKey(orig.address, "buyer.qie", "AUDITOR");
    expect(issuedKey.role).toBe("AUDITOR");
    const keys = await origClient.listApiKeys();
    expect(keys.keys.length).toBeGreaterThanOrEqual(2);
    const revoked = await origClient.revokeApiKey(issuedKey.keyId);
    expect(revoked.revoked).toBe(true);

    const wh = await origClient.registerWebhook("https://erp.example.com/hook", ["deal.funded"]);
    expect(wh.webhookId).toMatch(/^wh_/);
    const whList = await origClient.listWebhooks();
    expect(whList.webhooks.length).toBeGreaterThanOrEqual(1);
    const whRev = await origClient.revokeWebhook(wh.webhookId);
    expect(whRev.revoked).toBe(true);

    // ChartaClient: QIE ID establishment, compliance dossier & x402 helper
    const chartaSup = new ChartaClient({ baseUrl, apiKey: SUP_KEY, signer: sup });
    const est = await chartaSup.establishBusiness({
      qieId: "supplier.qie",
      legalName: "Supplier Corp",
      jurisdiction: "US",
      spendingPubKey: sup.signingKey.publicKey,
    });
    expect(est.qieId).toBe("supplier.qie");
    expect(est.operatorVerifiedAt).toBeNull();

    // RT-B-001: payouts need an operator-verified QIE ID. orig is the configured verifier.
    const verified = await origClient.verifyQieId("supplier.qie");
    expect(verified.operatorVerifiedAt).toEqual(expect.any(String));
    const repeat = await origClient.verifyQieId("supplier.qie");
    expect(repeat.operatorVerifiedAt).toBe(verified.operatorVerifiedAt);

    const resolved = await origClient.resolveQieId("supplier.qie");
    expect(resolved.actorAddress).toBe(sup.address);
    expect(resolved.operatorVerifiedAt).toBe(verified.operatorVerifiedAt);

    const dealMeta = await chartaSup.getDeal("SDK-DEAL-001");
    expect(dealMeta.totalAmountBaseUnits).toBe("REDACTED");

    const report = await chartaSup.getComplianceReport("SDK-DEAL-001");
    expect(report.reportVersion).toBe("charta-compliance-v1");

    const x402Created = await createDealWithX402({
      baseUrl,
      deal: {
        dealId: "SDK-X402-1",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Agent Job",
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            observerAddresses: [],
            amountBaseUnits: "1000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { task: "x402" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      },
      onPaymentRequired: async (req) => ({
        payer: orig.address,
        txHash: "0x" + "cd".repeat(32),
        amountBaseUnits: req.maxAmountRequired,
        signature: await orig.signMessage(`CHARTA-X402:${req.resource}:${"0x" + "cd".repeat(32)}`),
      }),
    });
    expect(x402Created.dealId).toBe("SDK-X402-1");

    const painXml = `<Document><CstmrCdtTrfInitn><GrpHdr><MsgId>SDK-PAIN-1</MsgId></GrpHdr><PmtInf><CdtTrfTxInf><PmtId><EndToEndId>E2E-1</EndToEndId></PmtId><Amt><InstdAmt Ccy="USDC">10.00</InstdAmt></Amt><Cdtr><Nm>Sup</Nm></Cdtr></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`;
    const painDeal = await origClient.createDealFromPain001(
      painXml,
      Math.floor(Date.now() / 1000) + 3600,
      {
        Sup: {
          actorAddress: sup.address,
          actorSpendingPubKey: sup.signingKey.publicKey,
          approverAddresses: [orig.address],
        },
      }
    );
    expect(painDeal.dealId).toBe("SDK-PAIN-1");
  });

  it("verifies webhook HMAC signatures and surfaces typed QieApiError", async () => {
    const secret = "whsec_sdk_123";
    const ts = "1700000000";
    const body = JSON.stringify({ event: "deal.funded", dealId: "SDK-DEAL-001" });
    const sig = "sha256=" + createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

    expect(verifyWebhookSignature(secret, ts, body, sig)).toBe(true);
    expect(verifyWebhookSignature(secret, ts, body, "sha256=" + "0".repeat(64))).toBe(false);

    const supClient = new QieDealClient({ baseUrl, apiKey: SUP_KEY, signer: sup });
    await expect(supClient.getScopedView("NON-EXISTENT-DEAL")).rejects.toBeInstanceOf(QieApiError);
  });
});
