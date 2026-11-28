import type { FastifyInstance } from "fastify";

/** Headers that dualFactorAuth reads on every authenticated /api operation. */
const AUTH_HEADER_PARAMETERS = [
  { name: "x-api-key", in: "header", required: true, description: "API key issued to the caller", schema: { type: "string" } },
  { name: "x-wallet-address", in: "header", required: true, description: "Wallet address bound to the API key", schema: { type: "string" } },
  {
    name: "x-wallet-signature",
    in: "header",
    required: true,
    description: "Signature by x-wallet-address over the request (method, path, body, timestamp, nonce)",
    schema: { type: "string" },
  },
  { name: "x-auth-timestamp", in: "header", required: true, description: "Unix time of the signed request", schema: { type: "string" } },
  { name: "x-auth-nonce", in: "header", required: true, description: "Single-use nonce for the signed request", schema: { type: "string" } },
];

const IDEMPOTENCY_KEY_PARAMETER = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description: "Repeats the stored response for the same payload. Reuse with a different payload is 422.",
  schema: { type: "string" },
};

const DEAL_ID_PATH_PARAMETER = { name: "id", in: "path", required: true, schema: { type: "string" } };

const UNAUTHORIZED = { description: "Missing or invalid API key, wallet signature, timestamp, or nonce" };
const RATE_LIMITED = { description: "Rate limit exceeded. Retry-After header gives the wait in seconds." };

/** Adds the auth headers and the 401 and 429 responses that every authenticated operation can return. */
function secured(op: {
  summary: string;
  description?: string;
  parameters?: unknown[];
  responses: Record<string, unknown>;
}) {
  return {
    ...op,
    parameters: [...AUTH_HEADER_PARAMETERS, ...(op.parameters ?? [])],
    responses: { ...op.responses, "401": UNAUTHORIZED, "429": RATE_LIMITED },
  };
}

export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Charta — Confidential Multiparty Deal Settlement API",
    version: "1.0.0",
    description:
      "Confidential multiparty deal sheets on one shared transaction: Canton-style role-scoped subtransaction views, per-transfer approvals, ECDH stealth + PLONK JoinSplit confidential QUSDC settlement, and ISO 20022 receipts on QIE V3.",
  },
  paths: {
    "/health": { get: { summary: "Service health", responses: { "200": { description: "OK" } } } },
    "/api/orgs/keys": {
      post: secured({
        summary: "Issue scoped API key (ORG_ADMIN). qieId must be established and bound to the caller's address.",
        responses: {
          "201": { description: "Issued" },
          "400": { description: "Invalid request body" },
          "403": { description: "Caller is not ORG_ADMIN for this address, or qieId is not bound to the caller" },
        },
      }),
      get: secured({ summary: "List caller API keys", responses: { "200": { description: "List" } } }),
    },
    "/api/orgs/keys/{keyId}": {
      delete: secured({
        summary: "Revoke an API key owned by the caller (ORG_ADMIN)",
        parameters: [{ name: "keyId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Revoked" },
          "403": { description: "Caller is not ORG_ADMIN" },
          "404": { description: "API key not found or not owned by caller" },
        },
      }),
    },
    "/api/deals": {
      get: secured({ summary: "List caller-authorized deals (paginated)", responses: { "200": { description: "Deals" } } }),
      post: secured({
        summary:
          "Create canonical deal sheet (idempotent). Optional dealSalt (0x + 64 hex); dealIdBytes32 = computeDealId(caller, dealSalt). Response includes dealSalt and dealIdBytes32. dealId may not start with org:. Leg limits: at most 255 legs (legIndex 0 to 254), and per leg at most 16 approvers and 64 observers; 1 <= approvalThreshold <= approvers. An actorQieId must name an established, operator-verified ID.",
        parameters: [IDEMPOTENCY_KEY_PARAMETER],
        responses: {
          "201": { description: "Created" },
          "200": { description: "Idempotent replay: the stored response for the same Idempotency-Key and payload" },
          "400": { description: "Invalid deal: reserved dealId, malformed amount, leg limits (1 to 255 legs), address, or an actorQieId that is not established and operator-verified (QIE ID <id> is not established and operator-verified)" },
          "403": { description: "Compliance policy rejected the deal (denylist, cap, or KYC)" },
          "409": { description: "A deal with this dealId, or this creator and dealSalt, already exists" },
          "422": { description: "Idempotency-Key was reused with a different payload" },
          "503": { description: "A required compliance adapter is not configured" },
        },
      }),
    },
    "/api/orgs/establish": {
      post: secured({
        summary: "Establish a .qie business profile bound to caller wallet",
        responses: {
          "201": { description: "Established. operatorVerifiedAt is null until an operator verifies the QIE ID." },
          "400": { description: "Invalid request body or .qie format" },
          "403": { description: "Caller is not ORG_ADMIN" },
          "409": { description: "QIE ID is already bound to another address" },
        },
      }),
    },
    "/api/qie-id/{qieId}": {
      get: secured({
        summary: "Resolve an established .qie business profile",
        parameters: [{ name: "qieId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Resolved. Includes operatorVerifiedAt (string or null)." },
          "404": { description: "QIE ID not established" },
        },
      }),
    },
    "/api/qie-id/{qieId}/verify": {
      post: secured({
        summary:
          "Operator-verify an established .qie ID. Caller must be ORG_ADMIN and listed in QIE_VERIFIER_ADDRESSES. Only verified QIE IDs can receive payouts. A repeat verify keeps the first operatorVerifiedAt.",
        parameters: [{ name: "qieId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Verified. Returns the profile with operatorVerifiedAt set." },
          "403": { description: "Caller is not an authorized verifier, the caller role is not ORG_ADMIN, or the caller verifies a QIE ID that its own address established (Verifiers cannot verify their own QIE ID)" },
          "404": { description: "QIE ID not established" },
        },
      }),
    },
    "/api/deals/from-pain001": {
      post: secured({
        summary: "Create deal sheet from ISO 20022 pain.001 XML. Same checks as POST /api/deals.",
        parameters: [IDEMPOTENCY_KEY_PARAMETER],
        responses: {
          "201": { description: "Created" },
          "200": { description: "Idempotent replay" },
          "400": { description: "Malformed pain.001, unmapped creditor, invalid leg, more than 255 legs, or an actorQieId that is not established and operator-verified" },
          "403": { description: "Compliance policy rejected the deal" },
          "409": { description: "Duplicate dealId or dealSalt" },
          "422": { description: "Idempotency-Key was reused with a different payload" },
          "503": { description: "A required compliance adapter is not configured" },
        },
      }),
    },
    "/api/x402/deals": {
      post: {
        summary: "Agent pay-per-deal creation via HTTP 402 (x402) QUSDC payment. The x-payment header carries the payment proof.",
        parameters: [
          { name: "x-payment", in: "header", required: false, description: "x402 payment proof for this request", schema: { type: "string" } },
          IDEMPOTENCY_KEY_PARAMETER,
        ],
        responses: {
          "201": { description: "Created" },
          "200": { description: "Idempotent replay" },
          "400": { description: "Invalid deal legs. Generic on purpose: a leg error never names a QIE ID, and the payment is released for reuse. Other invalid deal fields return their own message." },
          "402": { description: "Payment Required: payment missing, unverified, or already used" },
          "403": { description: "Compliance policy rejected the deal" },
          "409": { description: "Duplicate dealId, or the x402 reservation expired before the deal was confirmed" },
          "422": { description: "Idempotency-Key was reused with a different payload" },
          "429": { description: "Rate limit exceeded" },
          "503": { description: "x402 gateway not configured" },
        },
      },
    },
    "/api/deals/{id}": {
      get: secured({
        summary: "Fetch deal metadata (scoped access). A caller with no role in the deal gets 404, the same as a missing deal.",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: { "200": { description: "Deal metadata" }, "404": { description: "Deal not found" } },
      }),
    },
    "/api/deals/{id}/cancel": {
      post: secured({
        summary: "Cancel a DRAFT deal (originator only)",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: {
          "200": { description: "Cancelled" },
          "403": { description: "Caller is not the deal originator" },
          "404": { description: "Deal not found" },
          "409": { description: "Deal is not in DRAFT status" },
        },
      }),
    },
    "/api/deals/{id}/view": {
      get: secured({
        summary: "Get role-scoped subtransaction view with field redaction",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: { "200": { description: "View" }, "404": { description: "Deal not found" } },
      }),
    },
    "/api/deals/{id}/receipt": {
      get: secured({
        summary: "Get scoped verifiable receipt (JSON or ISO 20022 camt.054 XML)",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: {
          "200": { description: "Receipt" },
          "400": { description: "Invalid legIndex" },
          "403": { description: "Caller is not authorized for this leg" },
          "404": { description: "Deal or leg not found" },
        },
      }),
    },
    "/api/deals/{id}/relay-claim": {
      post: secured({
        summary: "Relay EIP-712 ClaimToStealth signature on-chain",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: {
          "200": { description: "Relayed" },
          "400": { description: "Invalid request body" },
          "403": { description: "Caller is not the actor or originator of this leg" },
          "404": { description: "Deal not found" },
          "422": { description: "Transaction would revert" },
          "429": { description: "Relayer gas budget exhausted" },
          "502": { description: "Relayed transaction failed or its outcome is unknown" },
          "503": { description: "Relayer temporarily unavailable" },
        },
      }),
    },
    "/api/deals/{id}/joinsplit": {
      post: secured({
        summary: "Relay PLONK JoinSplit + encrypted notes on-chain (disabled: API-created legs use keccak256 commitments)",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: {
          "200": { description: "Relayed" },
          "400": { description: "Invalid request body" },
          "403": { description: "Caller is not the actor or originator of this leg" },
          "404": { description: "Deal not found" },
          "409": { description: "Relay disabled for API-created deals" },
          "503": { description: "Relayer temporarily unavailable" },
        },
      }),
    },
    "/api/webhooks": {
      get: secured({ summary: "List caller webhook subscriptions", responses: { "200": { description: "Webhooks" } } }),
      post: secured({
        summary:
          "Register HMAC-SHA256 webhook subscription. events: 1 to 4 unique values from deal.funded, leg.approved, leg.settled, deal.expired.",
        responses: {
          "201": { description: "Registered" },
          "400": { description: "Invalid url or events, or the url targets a disallowed host" },
          "403": { description: "Caller role is not permitted" },
          "503": { description: "Webhook registration is temporarily unavailable" },
        },
      }),
    },
    "/api/webhooks/{webhookId}": {
      delete: secured({
        summary: "Revoke a webhook subscription",
        parameters: [{ name: "webhookId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Revoked" }, "404": { description: "Webhook not found or not owned by caller" } },
      }),
    },
    "/api/compliance/deals/{id}/audit-trail": {
      get: secured({
        summary: "Fetch chronological compliance audit trail for deal",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: { "200": { description: "Audit events" }, "404": { description: "Deal not found" } },
      }),
    },
    "/api/compliance/deals/{id}/report": {
      get: secured({
        summary: "Generate scoped compliance & Travel Rule dossier",
        parameters: [DEAL_ID_PATH_PARAMETER],
        responses: { "200": { description: "Compliance dossier" }, "404": { description: "Deal not found" } },
      }),
    },
    "/api/qiedex/quote": {
      get: secured({
        summary: "Get QIEDEX Mainnet QIE->QUSDC swap quote",
        responses: {
          "200": { description: "Quote" },
          "400": { description: "Invalid query parameters (for example slippageBps out of range)" },
          "422": { description: "Price impact above 10% without acceptHighImpact=true" },
          "503": { description: "QIEDEX quote unavailable" },
        },
      }),
    },
  },
};

export function registerDocsRoutes(app: FastifyInstance) {
  app.get("/openapi.json", async () => OPENAPI_SPEC);
  app.get("/docs", async (_req, reply) => {
    const html = `<!doctype html><html><head><title>QIE Deal API Docs</title>
<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:32px auto;padding:0 16px;line-height:1.5}
code{background:#f3f4f6;padding:2px 6px;border-radius:4px}pre{background:#111827;color:#f9fafb;padding:16px;border-radius:8px;overflow:auto}</style>
</head><body><h1>QIE Scoped Deal Sheet API v1.0.0</h1>
<p>OpenAPI 3.1 JSON: <a href="/openapi.json">/openapi.json</a></p>
<pre>${JSON.stringify(OPENAPI_SPEC.paths, null, 2)}</pre></body></html>`;
    return reply.type("text/html; charset=utf-8").send(html);
  });
}
