import type { FastifyInstance } from "fastify";

export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Charta — Zero-Leakage Multiparty Deal Settlement API",
    version: "1.0.0",
    description:
      "Confidential multiparty deal sheets on one shared transaction: Canton-style role-scoped subtransaction views, M-of-N authority, ECDH stealth + Groth16 JoinSplit confidential QUSDC settlement, and ISO 20022 receipts on QIE V3.",
  },
  paths: {
    "/health": { get: { summary: "Service health", responses: { "200": { description: "OK" } } } },
    "/api/orgs/keys": {
      post: { summary: "Issue scoped API key (ORG_ADMIN)", responses: { "201": { description: "Issued" } } },
      get: { summary: "List caller API keys", responses: { "200": { description: "List" } } },
    },
    "/api/deals": {
      get: { summary: "List caller-authorized deals (paginated)", responses: { "200": { description: "Deals" } } },
      post: { summary: "Create canonical deal sheet (idempotent)", responses: { "201": { description: "Created" } } },
    },
    "/api/orgs/establish": {
      post: { summary: "Establish a .qie business profile bound to caller wallet", responses: { "201": { description: "Established" } } },
    },
    "/api/qie-id/{qieId}": {
      get: { summary: "Resolve an established .qie business profile", responses: { "200": { description: "Resolved" } } },
    },
    "/api/deals/from-pain001": {
      post: { summary: "Create deal sheet from ISO 20022 pain.001 XML", responses: { "201": { description: "Created" } } },
    },
    "/api/x402/deals": {
      post: { summary: "Agent pay-per-deal creation via HTTP 402 (x402) QUSDC payment", responses: { "201": { description: "Created" }, "402": { description: "Payment Required" } } },
    },
    "/api/deals/{id}": {
      get: { summary: "Fetch deal metadata (scoped access)", responses: { "200": { description: "Deal metadata" } } },
    },
    "/api/deals/{id}/cancel": {
      post: { summary: "Cancel a DRAFT deal (originator only)", responses: { "200": { description: "Cancelled" } } },
    },
    "/api/deals/{id}/view": {
      get: { summary: "Get role-scoped subtransaction view with field redaction", responses: { "200": { description: "View" } } },
    },
    "/api/deals/{id}/receipt": {
      get: { summary: "Get scoped verifiable receipt (JSON or ISO 20022 camt.054 XML)", responses: { "200": { description: "Receipt" } } },
    },
    "/api/deals/{id}/relay-claim": {
      post: { summary: "Relay EIP-712 ClaimToStealth signature on-chain", responses: { "200": { description: "Relayed" } } },
    },
    "/api/deals/{id}/joinsplit": {
      post: { summary: "Relay Groth16 JoinSplit + encrypted notes on-chain", responses: { "200": { description: "Relayed" } } },
    },
    "/api/webhooks": {
      get: { summary: "List caller webhook subscriptions", responses: { "200": { description: "Webhooks" } } },
      post: { summary: "Register HMAC-SHA256 webhook subscription", responses: { "201": { description: "Registered" } } },
    },
    "/api/webhooks/{webhookId}": {
      delete: { summary: "Revoke a webhook subscription", responses: { "200": { description: "Revoked" } } },
    },
    "/api/compliance/deals/{id}/audit-trail": {
      get: { summary: "Fetch chronological compliance audit trail for deal", responses: { "200": { description: "Audit events" } } },
    },
    "/api/compliance/deals/{id}/report": {
      get: { summary: "Generate scoped compliance & Travel Rule dossier", responses: { "200": { description: "Compliance dossier" } } },
    },
    "/api/qiedex/quote": {
      get: { summary: "Get QIEDEX Mainnet QIE->QUSDC swap quote", responses: { "200": { description: "Quote" } } },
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
