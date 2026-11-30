# Charta Developer, SDK, Agent & Integration Guide

**Charta** — *Confidential Multiparty Deal Settlement on QIE*
*Confidential multiparty deal sheets on one shared transaction.*

---

## 1. Quickstart with `charta-sdk`

```ts
import { Wallet } from "ethers";
import { ChartaClient, encryptEnvelope, deriveStealthPrivateKey } from "charta-sdk";

const signer = new Wallet(process.env.CHARTA_PRIVATE_KEY!);
// No URL and no key: the client finds the hosted testnet API and signs with your wallet. Pass network: "mainnet" for the hosted mainnet API (real QUSDC).
// For your own API: new ChartaClient({ baseUrl, apiKey, signer }). Steps that need an
// org key or the verifier role (QIE ID verification, key issuance) need your own API.
const charta = new ChartaClient({ signer });

// 1. Establish your business .qie identity
await charta.establishBusiness({
  qieId: "acme.qie",
  legalName: "Acme Global Imports Ltd",
  jurisdiction: "SG",
  spendingPubKey: signer.signingKey.publicKey,
});

// 2. Create a multiparty deal referencing counterparty .qie IDs.
// Every leg that names an actorQieId must name an established, operator-verified ID. Verify it first
// (POST /api/qie-id/:qieId/verify). Otherwise the leg is rejected with 400 "QIE ID <id> is not established and operator-verified".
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
      approverAddresses: [signer.address], // approvers call approveTransfer on chain, one exact transfer digest at a time
      terms: { incoterms: "FOB", deliveryPort: "Singapore" },
      encryptedTermsBlob: encryptEnvelope(supplierPubKey, JSON.stringify({ unitPrice: "12.50" })),
      redactedFieldsForActor: [],
      redactedFieldsForObserver: ["incoterms"],
    },
  ],
}, "idem-po-2026-0042");

// The response includes dealIdBytes32 and dealSalt. The originator wallet funds the vault with both.
// `vault` is an ethers Contract for ConfidentialDealVault, connected to the originator wallet.
await vault.createAndFundDeal(
  deal.dealIdBytes32,
  deal.dealSalt,
  deal.dealRoot,
  totalAmountBaseUnits,
  expiresAt,
  deal.commitments,
  deal.legThresholds
);
```

### QIE ID legs
- Every leg that sets `actorQieId` must name an operator-verified QIE ID. An unregistered name and an established but unverified name are both rejected with `400 QIE ID <id> is not established and operator-verified`. This holds even when the leg also gives `actorAddress` and `actorSpendingPubKey`.
- For a verified ID, an explicit `actorAddress` or `actorSpendingPubKey` must match the registration. A mismatch is `400`.
- A leg without `actorQieId` must give `actorAddress` and `actorSpendingPubKey` itself.
- A verifier cannot verify a QIE ID that its own address established (`403 Verifiers cannot verify their own QIE ID`). Another authorized verifier must do it.
- A deal has 1 to 255 legs, and `legIndex` is 0 to 254. This applies to POST /api/deals and POST /api/deals/from-pain001 (pain.001 is capped at 255 legs). A larger deal returns `400` before any record is written.

### Deal ids and salts
- `dealSalt` is optional on `createDeal` and `createDealFromPain001`. Pass your own 0x + 64 hex salt, or let the server generate one.
- `computeDealId(creator, dealSalt)` and `randomDealSalt()` are exported from `charta-sdk`. The id is `bytes32(uint256(keccak256(abi.encode(creator, dealSalt))) >> 3)`. The top 3 bits are dropped so the id stays below the BN254 field and can be used as a ZK public input.
- The vault reverts with `InvalidDealId` unless `dealId == computeDealId(msg.sender, dealSalt)`. Do not derive ids from `keccak256(dealIdString)`.

---

### Approvals
Approvals are per transfer. Each approver calls `approveTransfer(dealId, legIndex, transferDigest)` on `ConfidentialDealVault` for one exact transfer. The digest comes from the SDK functions `joinSplitApprovalDigest` (JoinSplit) or `claimApprovalDigest` (stealth claim), which match the contract. A signer approves a digest once. Distinct signers per leg are capped at 16 across all of the leg's transfers. Revoking or re-granting a mandate invalidates that signer's earlier approvals. Check the exact transfer before approving: the digest alone does not show amounts.

## 2. RESTful API Surface (`/openapi.json` & `/docs`)

| Domain | Method & Path | Description |
|---|---|---|
| **QIE ID** | `POST /api/orgs/establish` | Bind `.qie` business profile to caller wallet (`ORG_ADMIN`). A new or changed profile starts with `operatorVerifiedAt: null`. Changing `legalName`, `jurisdiction`, or `spendingPubKey` clears verification |
| **QIE ID** | `GET /api/qie-id/:qieId` | Resolve `.qie` business profile, KYC flag, and `operatorVerifiedAt` |
| **QIE ID** | `POST /api/qie-id/:qieId/verify` | Operator verification (`ORG_ADMIN` key whose address is in `QIE_VERIFIER_ADDRESSES`). 403 for any other caller, and 403 when the caller verifies an ID its own address established. 404 if not established. Only verified IDs can receive payouts |
| **Org Keys** | `POST /api/orgs/keys` | Issue org-scoped `ORG_ADMIN`, `OPERATOR`, `AUDITOR`, or `ERP_SERVICE` key |
| **Org Keys** | `GET /api/orgs/keys` / `DELETE /api/orgs/keys/:keyId` | List or revoke org API keys |
| **Deals** | `POST /api/deals` | Create canonical deal sheet (`Idempotency-Key` supported). Optional `dealSalt`; response includes `dealSalt` and `dealIdBytes32` |
| **Deals** | `POST /api/deals/from-pain001` | Ingest ISO 20022 `pain.001` XML |
| **Deals** | `GET /api/deals?status=&limit=&offset=` | List caller-authorized deals (total redacted for non-originators) |
| **Deals** | `GET /api/deals/:id` / `POST /api/deals/:id/cancel` | Get metadata or cancel `DRAFT` deal |
| **Scoped View** | `GET /api/deals/:id/view` | Role-scoped view + field redaction + stealth envelope |
| **Receipts** | `GET /api/deals/:id/receipt?legIndex=0&format=xml` | Verifiable Merkle receipt (JSON or ISO 20022 `camt.054` XML) |
| **Relayer** | `POST /api/deals/:id/relay-claim` / `POST /api/deals/:id/joinsplit` | Gasless stealth claim & PLONK JoinSplit relay (JoinSplit returns `409` for API-created deals) |
| **Webhooks** | `POST /api/webhooks`, `GET /api/webhooks`, `DELETE /api/webhooks/:id` | HMAC-SHA256 signed event subscriptions. Each owner may hold 10 active registrations; the 11th returns 409 `Webhook limit reached`. Registration returns 503 until `WEBHOOK_ENCRYPTION_KEY` is set |
| **Compliance** | `GET /api/compliance/deals/:id/audit-trail` & `/report` | Scoped audit events & Travel Rule compliance dossier |
| **x402** | `POST /api/x402/deals` | HTTP `402` QUSDC pay-per-deal endpoint for autonomous agents. Off unless the server is configured with `x402Config`; without it the route returns 503 |
| **QIEDEX** | `GET /api/qiedex/quote` | Mainnet `QIE -> QUSDC` swap quote. The response has `amountOut`, `priceImpactPct`, and `router`. An upstream timeout (5 s), error, or malformed reply returns 503 `QIEDEX quote unavailable` |

---

## 2a. Request Signing

Every authenticated request sends five headers: `x-api-key`, `x-wallet-address`, `x-wallet-signature`, `x-auth-timestamp`, and `x-auth-nonce`. The SDK sets them. If you sign requests yourself:

1. Serialize the body once and hash the exact bytes you will send: `bodySha256` is the lowercase hex SHA-256 of those bytes. With no body, use the SHA-256 of the empty string.
2. Build the readable message: lines `Charta API request`, `This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.`, an empty line, then `Wallet: <lowercase address>`, `Request: <METHOD> <pathWithQuery>`, `Time: <timestamp>`, `Nonce: <nonce>` and `Body SHA-256: <bodySha256>`, joined with newlines. `METHOD` is uppercase. `pathWithQuery` is the path and query string exactly as sent. The older `QIE-DEAL-API:${METHOD}:${pathWithQuery}:${timestamp}:${nonce}:${bodySha256}` message is still accepted.
3. Sign it with EIP-191 `personal_sign`, and send the same body bytes. Do not re-serialize the body.

Changing the body, path, query, or method after signing invalidates the request.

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

### MCP Config (`charta-mcp-server`)
Add to Claude Desktop / Cursor / Antigravity MCP config. Only the signer key is required: the server finds the hosted testnet API. Set `CHARTA_NETWORK=mainnet` to find the hosted mainnet API instead. To use your own API, also set `CHARTA_API_URL` (and `CHARTA_API_KEY` if it issues keys).

```json
{
  "mcpServers": {
    "charta": {
      "command": "npx",
      "args": ["-y", "charta-mcp-server"],
      "env": {
        "CHARTA_SIGNER_PRIVATE_KEY": "0x..."
      }
    }
  }
}
```

The MCP tools `charta_create_deal` and `charta_ingest_pain001` accept an optional `dealSalt` and return `dealIdBytes32` and `dealSalt`.

### x402 Autonomous Agent Client
x402 is off by default. `POST /api/x402/deals` returns 503 unless the server is started with `x402Config`, and the shipped server does not set it. The 402 challenge has the same shape for every caller and does not depend on QIE ID state. The payment is checked before any leg is resolved. A paid request whose legs fail the QIE ID checks gets `400 {"error":"Invalid deal legs"}` with no QIE ID detail, and the payment is released for reuse.

```ts
import { createDealWithX402 } from "charta-sdk";

const created = await createDealWithX402({
  baseUrl: "http://127.0.0.1:4000",
  deal: dealPayload,
  onPaymentRequired: async (req) => ({
    payer: agentAddress,
    txHash: qusdcTransferTxHash,
    amountBaseUnits: req.maxAmountRequired,
    // EIP-191 signature by the payer (agentWallet, an ethers Wallet for agentAddress) over
    // CHARTA-X402:<resource>:<txHash>. The server rejects a payment without it.
    signature: await agentWallet.signMessage(`CHARTA-X402:${req.resource}:${qusdcTransferTxHash}`),
  }),
});
```

---

## 5. ZK Proofs (PLONK) and Vault Wiring

Charta uses snarkjs PLONK proofs for deal claims and JoinSplit transfers. Groth16 is removed, and the vault has no setter functions.

- Keys: `circuits/build/deal_claim_plonk.zkey` (6 public signals) and `circuits/build/joinsplit_plonk.zkey` (7 public signals).
- JoinSplit public signals, in order: `dealId, legIndex, inCommitment, inNullifier, outCommitment0, outCommitment1, notesHash`.
- `encodePlonkProof(proof, publicSignals)` from `charta-sdk` returns `proof` as `abi.encode(uint256[24])` (768 bytes) and `publicInputs` as bytes32 values. It matches `snarkjs.plonk.exportSolidityCallData`.
- `notesHash = keccak256(abi.encode(bytes enc0, bytes enc1)) >> 3`, the same value the vault computes. Encrypt both notes before proving, and prove over those exact bytes.
- Deploy with `contracts/script/DeployQIE.s.sol`. The vault constructor takes `(token, zkDealVerifier, joinSplitVerifier)`. Do not call `setZKVerifier` or `setJoinSplitVerifier`; they no longer exist.

---

## 6. Server Configuration (Operators)

`api/.env.example` lists every variable and its default. These change security or behavior:

| Variable | Behavior |
|---|---|
| `TRUST_PROXY` | Comma-separated proxy IPs or CIDR ranges. `X-Forwarded-For` is used only when the socket peer is on this list. Empty trusts no proxy. A bare integer, `true`, or a malformed entry stops startup. |
| `API_KEYS_JSON` | Bootstrap keys. A malformed entry stops startup. A key's `actorAddress` and `qieId` cannot change while the key exists. |
| `QIE_VERIFIER_ADDRESSES` | Wallets that may verify `.qie` IDs. Empty means nobody. Keep this key separate from business keys. |
| `POLL_INTERVAL_MS` | Chain sync interval: an integer from 1000 to 2147483647. Default 10000. A malformed value stops startup. |
| `WEBHOOK_ENCRYPTION_KEY` | 32-byte key for webhook secrets at rest. Without it, webhook registration returns 503. |
| `QIE_CHAIN_ID` | Must match `QIE_RPC_URL`: 1983 or 1990. Startup fails on any other value. |
