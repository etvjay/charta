> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.

# Handoff: Enterprise Business API Upgrade

## Summary of Changes
Closed all identified production-readiness gaps in the QIE Scoped Multiparty Deal Sheet Business API (`api/`):

1. **Dynamic API Keys & Org RBAC** (`api/src/auth/apiKeyService.ts`, `api/src/auth/dualFactorAuth.ts`, `api/src/routes/deals.ts`)
   - SHA-256 hashed API keys (`key_hash`) with `ORG_ADMIN`, `OPERATOR`, `AUDITOR`, and `ERP_SERVICE` roles.
   - `POST /api/orgs/keys`, `GET /api/orgs/keys`, `DELETE /api/orgs/keys/:keyId` (org-scoped to caller's organization address).
   - Dual-factor signature/timestamp/nonce verification runs before RBAC role checks (`RT-004`).

2. **Per-Key & Pre-Auth Rate Limiting** (`api/src/middleware/rateLimiter.ts`)
   - Fixed-window `RateLimiter` returning `429` with `Retry-After` header, pre-auth IP throttling, per-key throttling, and expired-bucket pruning (`RT-005`).

3. **Deal Listing, Pagination & Privacy Isolation** (`api/src/services/dealService.ts`, `api/src/routes/deals.ts`)
   - `GET /api/deals?status=...&limit=...&offset=...` scoped strictly to deals where the caller is originator or an authorized leg participant.
   - `totalAmountBaseUnits` redacted (`"REDACTED"`) for non-originator callers (`RT-009`).
   - Optional client-side E2EE `encryptedTermsBlob` preserved per leg.

4. **On-Chain Event Sync, Reconciliation & Hosted Relayer** (`api/src/services/chainSyncService.ts`, `api/src/adapters/evmRelayerAdapter.ts`, `api/src/server.ts`)
   - `ChainSyncService.applyEventBatch` atomically reconciles `DealFunded`, `LegApproved`, `NoteSpent`, `ConfidentialNoteTransferred`, and `DealRefunded` into SQLite and advances `chain_sync_cursor`.
   - `EvmRelayerAdapter` + `pollVaultEvents` wire `ethers` v6 RPC event polling and `POST /api/deals/:id/relay-claim` + `POST /api/deals/:id/joinsplit` with strict JSON schemas and leg-level authorization (`RT-002`).

5. **Signed HMAC-SHA256 Webhooks** (`api/src/services/webhookService.ts`)
   - `POST /api/webhooks` with SSRF protection (`https://` required; loopback, link-local, and RFC1918/private hosts blocked) and 5s delivery timeout (`RT-001`).
   - Signs deliveries with `X-QIE-Signature-256: sha256=<hmac>` over `${timestamp}.${body}`.

6. **Inbound ISO 20022 `pain.001` & QIE Pass Policy Gate** (`api/src/adapters/pain001Parser.ts`, `api/src/adapters/qiePassAdapter.ts`)
   - `POST /api/deals/from-pain001` parses `pain.001` XML into canonical `CreateDealInput` with 6-decimal `BigInt` precision, 512KB cap, case-insensitive DTD/ENTITY XXE rejection (`RT-007`), and `approverAddresses`/`observerAddresses` support.
   - Optional `requireVerifiedKyc` enforces QIE Pass attestation across originator, actors, approvers, and observers (`RT-008`).

7. **OpenAPI 3.1 Spec, Docs & Postgres Abstraction** (`api/src/routes/openapi.ts`, `api/src/db/store.ts`)
   - `GET /openapi.json` and `GET /docs` interactive reference.
   - `IDealStore` + `PostgresDealStore` + `SqliteDealStore` storage abstraction.
