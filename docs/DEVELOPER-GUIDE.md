# Charta Developer, SDK, Agent & Integration Guide

**Charta** — *Zero-Leakage Multiparty Deal Settlement on QIE*
*Confidential multiparty deal sheets on one shared transaction.*

---

## 1. Quickstart with `charta-sdk`

```ts
import { Wallet } from "ethers";
import { ChartaClient, encryptEnvelope, deriveStealthPrivateKey } from "charta-sdk";

const signer = new Wallet(process.env.CHARTA_PRIVATE_KEY!);
const charta = new ChartaClient({
  baseUrl: "http://127.0.0.1:4000",
  apiKey: process.env.CHARTA_API_KEY!,
  signer,
});

// 1. Establish your business .qie identity
await charta.establishBusiness({
  qieId: "acme.qie",
  legalName: "Acme Global Imports Ltd",
  jurisdiction: "SG",
  spendingPubKey: signer.signingKey.publicKey,
});

// 2. Create a multiparty deal referencing counterparty .qie IDs
const deal = await charta.createDeal({
  dealId: "PO-2026-0042",
  expiresAt: Math.floor(Date.now() / 1000) + 86400,
  requireVerifiedKyc: true,
  legs: [
    {
      legIndex: 0,
      title: "Raw Materials",
      actorQieId: "supplier.qie",
      observerAddresses: [],
      amountBaseUnits: "250000000", // 250.00 QUSDC (6 decimals)
      approvalThreshold: 1,
      approverAddresses: [signer.address],
      terms: { incoterms: "FOB", deliveryPort: "Singapore" },
      encryptedTermsBlob: encryptEnvelope(supplierPubKey, JSON.stringify({ unitPrice: "12.50" })),
      redactedFieldsForActor: [],
      redactedFieldsForObserver: ["incoterms"],
    },
  ],
}, "idem-po-2026-0042");
```

---

## 2. RESTful API Surface (`/openapi.json` & `/docs`)

| Domain | Method & Path | Description |
|---|---|---|
| **QIE ID** | `POST /api/orgs/establish` | Bind `.qie` business profile to caller wallet (`ORG_ADMIN`) |
| **QIE ID** | `GET /api/qie-id/:qieId` | Resolve `.qie` business profile & KYC flag |
| **Org Keys** | `POST /api/orgs/keys` | Issue org-scoped `ORG_ADMIN`, `OPERATOR`, `AUDITOR`, or `ERP_SERVICE` key |
| **Org Keys** | `GET /api/orgs/keys` / `DELETE /api/orgs/keys/:keyId` | List or revoke org API keys |
| **Deals** | `POST /api/deals` | Create canonical deal sheet (`Idempotency-Key` supported) |
| **Deals** | `POST /api/deals/from-pain001` | Ingest ISO 20022 `pain.001` XML |
| **Deals** | `GET /api/deals?status=&limit=&offset=` | List caller-authorized deals (total redacted for non-originators) |
| **Deals** | `GET /api/deals/:id` / `POST /api/deals/:id/cancel` | Get metadata or cancel `DRAFT` deal |
| **Scoped View** | `GET /api/deals/:id/view` | Role-scoped view + field redaction + stealth envelope |
| **Receipts** | `GET /api/deals/:id/receipt?legIndex=0&format=xml` | Verifiable Merkle receipt (JSON or ISO 20022 `camt.054` XML) |
| **Relayer** | `POST /api/deals/:id/relay-claim` / `POST /api/deals/:id/joinsplit` | Gasless stealth claim & Groth16 JoinSplit relay |
| **Webhooks** | `POST /api/webhooks`, `GET /api/webhooks`, `DELETE /api/webhooks/:id` | HMAC-SHA256 signed event subscriptions |
| **Compliance** | `GET /api/compliance/deals/:id/audit-trail` & `/report` | Scoped audit events & Travel Rule compliance dossier |
| **x402** | `POST /api/x402/deals` | HTTP `402` QUSDC pay-per-deal endpoint for autonomous agents |
| **QIEDEX** | `GET /api/qiedex/quote` | Mainnet `QIE -> QUSDC` swap quote |

---

## 3. ERP Webhook Verification

Every webhook delivery includes `X-QIE-Event`, `X-QIE-Timestamp`, and `X-QIE-Signature-256`:

```ts
import { verifyWebhookSignature } from "charta-sdk";

const ok = verifyWebhookSignature(
  process.env.CHARTA_WEBHOOK_SECRET!,
  req.headers["x-qie-timestamp"],
  rawBody,
  req.headers["x-qie-signature-256"]
);
```

---

## 4. AI Agent Integrations (MCP & x402)

### MCP Config (`@charta/mcp-server`)
Add to Claude Desktop / Cursor / Antigravity MCP config:

```json
{
  "mcpServers": {
    "charta": {
      "command": "node",
      "args": ["/home/ubuntu/qie/mcp/dist/index.js"],
      "env": {
        "CHARTA_API_URL": "http://127.0.0.1:4000",
        "CHARTA_API_KEY": "qie_live_...",
        "CHARTA_SIGNER_PRIVATE_KEY": "0x..."
      }
    }
  }
}
```

### x402 Autonomous Agent Client
```ts
import { createDealWithX402 } from "charta-sdk";

const created = await createDealWithX402({
  baseUrl: "http://127.0.0.1:4000",
  deal: dealPayload,
  onPaymentRequired: async (req) => ({
    payer: agentAddress,
    txHash: qusdcTransferTxHash,
    amountBaseUnits: req.maxAmountRequired,
  }),
});
```
