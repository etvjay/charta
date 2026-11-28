# Handoff Record — Task 4: Fastify + SQLite Business API, Dual-Factor Auth & Scoped Views

**Timestamp:** 2026-11-26T17:44Z  
**Reviewer Verdict:** `APPROVED` (`qie-redteam-reviewer`, after 1 red-team fix cycle)

## 1. Files Created / Modified
- [`api/package.json`](../../api/package.json), [`api/vitest.config.ts`](../../api/vitest.config.ts) — Fastify v5, `ethers` v6, `vitest`, Node 24 built-in `node:sqlite`.
- [`api/src/domain/types.ts`](../../api/src/domain/types.ts) — Domain types (`DealRecord`, `DealLegInput`, `ScopedDealView`, `StealthEnvelope`).
- [`api/src/db/sqlite.ts`](../../api/src/db/sqlite.ts) — `node:sqlite` (`DatabaseSync`) schema (`deals`, `deal_legs`, `idempotency_keys`, `auth_nonces`, `audit_events`).
- [`api/src/auth/dualFactorAuth.ts`](../../api/src/auth/dualFactorAuth.ts) — Dual-factor auth (API Key + EIP-191 signature + 5-min timestamp + `x-auth-nonce` replay cache).
- [`api/src/crypto/stealth.ts`](../../api/src/crypto/stealth.ts) — Non-custodial ERC-5564 secp256k1 EC point addition (`SigningKey.addPoints`).
- [`api/src/crypto/merkle.ts`](../../api/src/crypto/merkle.ts) — Sorted-pair Keccak256 Merkle tree & inclusion proof verification.
- [`api/src/services/dealService.ts`](../../api/src/services/dealService.ts) — `createDeal` (canonical JSON idempotency, duplicate `legIndex` guard), `getScopedView` (role projection + field redaction).
- [`api/src/routes/deals.ts`](../../api/src/routes/deals.ts), [`api/src/app.ts`](../../api/src/app.ts) — Fastify routes & JSON Schema validation (6-decimal integer regex `^[0-9]{1,15}$`).
- [`api/test/scopedView.test.ts`](../../api/test/scopedView.test.ts) — 5 unit + red-team tests.

## 2. Red-Team Findings Resolved
- `RT-001` (CRITICAL): Composite `idempotency_keys` PK `(actor_address, method, path, idempotency_key)` + canonical JSON hashing.
- `RT-002` (WARNING): Non-custodial EC point addition in `stealth.ts`.
- `RT-003` (WARNING): Duplicate `legIndex` returns `400`; `EVM_ADDRESS_SCHEMA` enforced on `observerAddresses` and `approverAddresses`.
- `RT-004` (WARNING): `x-auth-nonce` replay cache + full `req.url` in signed challenge. Superseded: the signed message now also covers `bodySha256` (the SHA-256 of the exact body bytes) and uses an uppercase method. See `docs/handoffs/SDK.md`.
- `RT-005` (SUGGESTION): Added tests for `1e18` rejection, `OBSERVER` redaction, expired timestamp, nonce replay, and cross-caller idempotency.

## 3. Evidence Executed
- `cd /home/ubuntu/qie/api && npm test && npm run typecheck` → Exit `0`; `5 passed (5)` in `test/scopedView.test.ts`; `tsc --noEmit` 0 errors.
