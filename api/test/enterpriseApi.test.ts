import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";
import { webhookTestConfig } from "./helpers/webhookTestConfig.js";
import type { WebhookTransport } from "../src/services/webhookService.js";
import { StaticQiePassAdapter } from "../src/adapters/qiePassAdapter.js";
import type { ChainSyncService, IRelayerAdapter } from "../src/services/chainSyncService.js";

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

describe("Enterprise Business API Upgrade", () => {
  const orig = Wallet.createRandom();
  const sup = Wallet.createRandom();
  const obs = Wallet.createRandom();
  const outsider = Wallet.createRandom();

  const ORIG_KEY = "qie_live_orig_admin_001";
  const SUP_KEY = "qie_live_sup_op_002";
  const OUT_KEY = "qie_live_out_003";

  it("supports dynamic API key issuance, RBAC enforcement, and key revocation", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
      },
    });

    // The qieId must be established and bound to the caller before a key can carry it (D-5)
    const establishBody = {
      qieId: "buyer.qie",
      legalName: "Buyer Ltd",
      jurisdiction: "US",
      spendingPubKey: orig.signingKey.compressedPublicKey,
    };
    const establishHeaders = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/orgs/establish", establishBody);
    const establishRes = await app.inject({ method: "POST", url: "/api/orgs/establish", headers: establishHeaders, payload: establishBody });
    expect(establishRes.statusCode).toBe(201);

    // Issue an AUDITOR key for orig's org
    const signBody1 = { actorAddress: orig.address, qieId: "buyer.qie", role: "AUDITOR" };
    const issueHeaders = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/orgs/keys", signBody1);
    const issueRes = await app.inject({
      method: "POST",
      url: "/api/orgs/keys",
      headers: issueHeaders,
      payload: signBody1,
    });
    expect(issueRes.statusCode).toBe(201);
    const issued = issueRes.json() as { keyId: string; rawApiKey: string; role: string };
    expect(issued.role).toBe("AUDITOR");
    expect(issued.rawApiKey.startsWith("qie_live_")).toBe(true);

    // AUDITOR cannot create a deal (403 RBAC)
    const signBody2 = {
        dealId: "DEAL-RBAC-1",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Supply",
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            observerAddresses: [],
            amountBaseUnits: "1000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { po: "PO-1" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      };
    const createHeaders = await signAuthHeaders(orig, issued.rawApiKey, "POST", "/api/deals", signBody2);
    const forbiddenRes = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: createHeaders,
      payload: signBody2,
    });
    expect(forbiddenRes.statusCode).toBe(403);

    // List keys as orig (bootstrap ORG_ADMIN + issued AUDITOR)
    const listHeaders = await signAuthHeaders(orig, ORIG_KEY, "GET", "/api/orgs/keys");
    const listRes = await app.inject({ method: "GET", url: "/api/orgs/keys", headers: listHeaders });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json() as { keys: unknown[] }).keys.length).toBe(2);

    // Revoke auditor key
    const delPath = `/api/orgs/keys/${issued.keyId}`;
    const delHeaders = await signAuthHeaders(orig, ORIG_KEY, "DELETE", delPath);
    const delRes = await app.inject({ method: "DELETE", url: delPath, headers: delHeaders });
    expect(delRes.statusCode).toBe(200);

    // Revoked key is rejected with 401
    const afterHeaders = await signAuthHeaders(orig, issued.rawApiKey, "GET", "/api/deals");
    const afterRes = await app.inject({ method: "GET", url: "/api/deals", headers: afterHeaders });
    expect(afterRes.statusCode).toBe(401);
  });

  it("enforces per-key rate limiting with 429 and Retry-After", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      rateLimitMax: 2,
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
      },
    });

    for (let i = 0; i < 2; i++) {
      const h = await signAuthHeaders(orig, ORIG_KEY, "GET", "/api/deals");
      const r = await app.inject({ method: "GET", url: "/api/deals", headers: h });
      expect(r.statusCode).toBe(200);
    }

    const h3 = await signAuthHeaders(orig, ORIG_KEY, "GET", "/api/deals");
    const r3 = await app.inject({ method: "GET", url: "/api/deals", headers: h3 });
    expect(r3.statusCode).toBe(429);
    expect(Number(r3.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("lists deals with pagination, status filtering, and strict actor isolation", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
        [OUT_KEY]: { actorAddress: outsider.address, qieId: "outsider.qie" },
      },
    });

    for (const id of ["DEAL-LIST-1", "DEAL-LIST-2"]) {
      const signBody3 = {
          dealId: id,
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          legs: [
            {
              legIndex: 0,
              title: "Supply",
              actorAddress: sup.address,
              actorSpendingPubKey: sup.signingKey.publicKey,
              observerAddresses: [],
              amountBaseUnits: "2500000",
              approvalThreshold: 1,
              approverAddresses: [orig.address],
              terms: { invoice: id },
              encryptedTermsBlob: "0xdeadbeef",
              redactedFieldsForActor: [],
              redactedFieldsForObserver: [],
            },
          ],
        };
      const h = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody3);
      const res = await app.inject({
        method: "POST",
        url: "/api/deals",
        headers: h,
        payload: signBody3,
      });
      expect(res.statusCode).toBe(201);
    }

    // Supplier sees 2 deals, paginated limit=1
    const listUrl = "/api/deals?status=DRAFT&limit=1&offset=0";
    const supHeaders = await signAuthHeaders(sup, SUP_KEY, "GET", listUrl);
    const supRes = await app.inject({
      method: "GET",
      url: listUrl,
      headers: supHeaders,
    });
    expect(supRes.statusCode).toBe(200);
    const body = supRes.json() as { total: number; deals: Array<{ dealId: string }> };
    expect(body.total).toBe(2);
    expect(body.deals.length).toBe(1);

    // Outsider sees 0 deals
    const outHeaders = await signAuthHeaders(outsider, OUT_KEY, "GET", "/api/deals");
    const outRes = await app.inject({ method: "GET", url: "/api/deals", headers: outHeaders });
    expect(outRes.statusCode).toBe(200);
    expect((outRes.json() as { total: number }).total).toBe(0);

    // encryptedTermsBlob is preserved in scoped view
    const viewPath = "/api/deals/DEAL-LIST-1/view";
    const viewHeaders = await signAuthHeaders(sup, SUP_KEY, "GET", viewPath);
    const viewRes = await app.inject({ method: "GET", url: viewPath, headers: viewHeaders });
    expect(viewRes.statusCode).toBe(200);
    expect(viewRes.json().legs[0].encryptedTermsBlob).toBe("0xdeadbeef");
  });

  it("ingests ISO 20022 pain.001 XML and rejects XXE DOCTYPE", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
      },
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr><MsgId>MSG-ISO-9001</MsgId></GrpHdr>
    <PmtInf>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>E2E-SUP-1</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="USDC">1250.50</InstdAmt></Amt>
        <Cdtr><Nm>Supplier Corp</Nm></Cdtr>
      </CdtTrfTxInf>
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`;

    const signBody4 = {
        xml,
        expiresAt: Math.floor(Date.now() / 1000) + 7200,
        actorMapping: {
          "Supplier Corp": {
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            approverAddresses: [orig.address],
            observerAddresses: [obs.address],
          },
        },
      };
    const h1 = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals/from-pain001", signBody4);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/deals/from-pain001",
      headers: h1,
      payload: signBody4,
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().totalAmountBaseUnits).toBe("1250500000");

    // XXE DOCTYPE rejection
    const xxeXml = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><Document/>`;
    const signBody5 = {
        xml: xxeXml,
        expiresAt: Math.floor(Date.now() / 1000) + 7200,
        actorMapping: {},
      };
    const h2 = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals/from-pain001", signBody5);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/deals/from-pain001",
      headers: h2,
      payload: signBody5,
    });
    expect(r2.statusCode).toBe(400);
  });

  it("enforces optional QIE Pass KYC policy gate on deal creation", async () => {
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
      },
      qiePassAdapter: new StaticQiePassAdapter([orig.address]), // sup is NOT verified
    });

    const baseLeg = {
      legIndex: 0,
      title: "Supply",
      actorAddress: sup.address,
      actorSpendingPubKey: sup.signingKey.publicKey,
      observerAddresses: [],
      amountBaseUnits: "1000000",
      approvalThreshold: 1,
      approverAddresses: [orig.address],
      terms: { po: "PO-KYC" },
      redactedFieldsForActor: [],
      redactedFieldsForObserver: [],
    };

    const signBody6 = {
        dealId: "DEAL-KYC-FAIL",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        requireVerifiedKyc: true,
        legs: [baseLeg],
      };
    const h1 = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody6);
    const blocked = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: h1,
      payload: signBody6,
    });
    expect(blocked.statusCode).toBe(403);
  });

  it("reconciles on-chain events, dispatches HMAC-SHA256 webhooks, relays txs, and serves OpenAPI", async () => {
    const deliveredWebhooks: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockTransport: WebhookTransport = async (req) => {
      deliveredWebhooks.push({
        url: `https://${req.hostname}${req.path}`,
        headers: req.headers,
        body: req.body,
      });
      return { status: 200 };
    };

    let relayJoinSplitCalls = 0;
    const mockRelayer: IRelayerAdapter = {
      async relayClaimToStealth() {
        return { txHash: "0x" + "aa".repeat(32) };
      },
      async relayJoinSplit() {
        relayJoinSplitCalls += 1;
        return { txHash: "0x" + "bb".repeat(32) };
      },
    };

    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
      },
      ...webhookTestConfig(),
      webhookTransport: mockTransport,
      relayerAdapter: mockRelayer,
    });

    // Register webhook
    const signBody7 = {
        url: "https://erp.example.com/qie-hook",
        events: ["deal.funded", "leg.settled"],
      };
    const whHeaders = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/webhooks", signBody7);
    const whRes = await app.inject({
      method: "POST",
      url: "/api/webhooks",
      headers: whHeaders,
      payload: signBody7,
    });
    expect(whRes.statusCode).toBe(201);
    const webhookSecret = (whRes.json() as { secret: string }).secret;

    // Create deal
    const dealId = "DEAL-SYNC-1";
    const signBody8 = {
        dealId,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        legs: [
          {
            legIndex: 0,
            title: "Supply",
            actorAddress: sup.address,
            actorSpendingPubKey: sup.signingKey.publicKey,
            observerAddresses: [],
            amountBaseUnits: "5000000",
            approvalThreshold: 1,
            approverAddresses: [orig.address],
            terms: { po: "PO-SYNC" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      };
    const createH = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/deals", signBody8);
    const createRes = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: createH,
      payload: signBody8,
    });
    expect(createRes.statusCode).toBe(201);
    // dealIdBytes32 is derived server-side from the creator and dealSalt (SPEC A).
    const dealIdBytes32 = (createRes.json() as { dealIdBytes32: string }).dealIdBytes32;

    // Apply on-chain event batch
    const syncSvc = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
    const { updatedDeals } = await syncSvc.applyEventBatch({
      toBlock: 105,
      dealFunded: [{ dealIdBytes32, txHash: "0x" + "11".repeat(32), blockNumber: 101 }],
      transferApproved: [],
      noteSpent: [
        {
          dealIdBytes32,
          legIndex: 0,
          nullifier: "0x" + "44".repeat(32),
          txHash: "0x" + "55".repeat(32),
          blockNumber: 102,
        },
      ],
      encryptedNotes: [],
      dealRefunded: [],
    });
    expect(updatedDeals).toBe(2);
    expect(await syncSvc.getLastSyncedBlock()).toBe(105);
    expect(deliveredWebhooks.length).toBe(2);

    // Verify HMAC-SHA256 webhook signature
    const hook = deliveredWebhooks[1];
    const ts = hook.headers["X-QIE-Timestamp"];
    const expectedSig =
      "sha256=" + createHmac("sha256", webhookSecret).update(`${ts}.${hook.body}`).digest("hex");
    expect(hook.headers["X-QIE-Signature-256"]).toBe(expectedSig);

    // Relay endpoints (with full schema & leg authorization)
    const claimPath = `/api/deals/${dealId}/relay-claim`;
    const signBody9 = {
        legIndex: 0,
        stealthAddress: "0x" + "22".repeat(20),
        amountBaseUnits: "5000000",
        salt: "0x" + "77".repeat(32),
        signature: "0x" + "00".repeat(65),
        deadline: 9999999999,
      };
    const claimH = await signAuthHeaders(sup, SUP_KEY, "POST", claimPath, signBody9);
    const claimRes = await app.inject({
      method: "POST",
      url: claimPath,
      headers: claimH,
      payload: signBody9,
    });
    expect(claimRes.statusCode).toBe(200);
    expect(claimRes.json().txHash).toBe("0x" + "aa".repeat(32));

    // SSRF webhook registration blocked
    const signBody10 = { url: "http://169.254.169.254/latest/meta-data/", events: ["deal.funded"] };
    const ssrfH = await signAuthHeaders(orig, ORIG_KEY, "POST", "/api/webhooks", signBody10);
    const ssrfRes = await app.inject({
      method: "POST",
      url: "/api/webhooks",
      headers: ssrfH,
      payload: signBody10,
    });
    expect(ssrfRes.statusCode).toBe(400);

    const jsPath = `/api/deals/${dealId}/joinsplit`;
    const signBody11 = {
        legIndex: 0,
        inCommitment: "0x" + "33".repeat(32),
        inNullifier: "0x" + "44".repeat(32),
        outCommitments: ["0x" + "55".repeat(32), "0x" + "66".repeat(32)],
        encryptedNotes: ["0xaa", "0xbb"],
        proof: "0x" + "12".repeat(64),
      };
    const jsH = await signAuthHeaders(sup, SUP_KEY, "POST", jsPath, signBody11);
    const jsRes = await app.inject({
      method: "POST",
      url: jsPath,
      headers: jsH,
      payload: signBody11,
    });
    // API-created legs use keccak256 commitments that the JoinSplit circuit cannot verify.
    // The route refuses before the relayer sends a transaction that would always revert.
    expect(jsRes.statusCode).toBe(409);
    expect(jsRes.json().error).toContain("keccak256");
    expect(relayJoinSplitCalls).toBe(0);

    // OpenAPI & Docs
    const specRes = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(specRes.statusCode).toBe(200);
    expect(specRes.json().openapi).toBe("3.1.0");
    const docsRes = await app.inject({ method: "GET", url: "/docs" });
    expect(docsRes.statusCode).toBe(200);
  });
});
