# Charta — Full Agent Handoff Document

> **Superseded on 2026-11-30.** This document describes the state of the build on 2026-11-28. The current
> handoff is [HANDOFF-2026-11-30-2000.md](HANDOFF-2026-11-30-2000.md), which covers the mainnet deployment,
> the recipient claim flow on both chains, and what is left to do. Read that one first. The sections below
> still describe the contracts, the API, the SDK and the MCP server accurately, but the test counts, the
> deployment list and the remaining tasks in section 3 are out of date.

**Date:** 2026-11-28  
**Repo:** `<repo>` (`master` branch; local commits only, nothing pushed; HEAD before the 2026-11-28 hardening work was `265dfad`)  
**Product Name:** **Charta** — *Confidential Multiparty Deal Settlement on QIE*  
**Subtitle:** *Confidential multiparty deal sheets on one shared transaction.*  
**Target Event:** QIE Hackathon 3.0 (Mainnet Edition) — Deadline **23:59 CET, Nov 30, 2026**  
**Tracks:** **Commerce & Real World** (primary) · **DeFi & Financial Infrastructure** (secondary)

---

## 1. Mandatory Rules & User Constraints (READ FIRST)

1. **Superpowers Workflow Gate (`~/.gemini/GEMINI.md`):**
   - Always read and follow `~/.gemini/config/plugins/superpowers/skills/using-superpowers/SKILL.md` first.
   - Apply `test-driven-development` (RED -> watch fail -> minimal GREEN) for new features/bugfixes, `systematic-debugging` for bugs/failures, `writing-plans`/`executing-plans` for multi-step work, and `verification-before-completion` (run full verification command **after** final edit) before claiming anything passes.
2. **Project Environment Rules (`<repo>/SKILL.md`):**
   - **Solidity:** Pin `solc 0.8.24` and `evm_version = "paris"` (**NO `PUSH0`** — QIE V3 reverts on Shanghai+ `PUSH0`).
   - **QUSDC (Mainnet `1990`):** `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, **`6` decimals** (`1 QUSDC = 1_000_000`). **No EIP-2612 `permit`** — always use standard `approve` + `transferFrom`.
   - **Gas / Fees:** Always use dynamic EIP-1559 Type-2 fee estimation; never hardcode Testnet gas (`7` wei) onto Mainnet (`1+ gwei`).
   - **RPCs:**
     - Mainnet (`1990`): `https://rpc1mainnet.qie.digital` (fallbacks `rpc2mainnet`..`rpc5mainnet`) · Blockscout `https://mainnet.qie.digital/api/`
     - Testnet (`1983`): `https://rpc4testnet.qie.digital` (`rpc1testnet` timed out previously; fallbacks `rpc2/3/5/6testnet`) · Blockscout `https://testnet.qie.digital/api/`
   - **UI Constraint:** User explicitly instructed **"dont touch ui"** — do **not** edit `<repo>/ui/` unless the user explicitly asks to wire or modify the frontend.
   - **Red-Team Review Gate:** Use `qie-redteam-reviewer` (`skills/qie-redteam-reviewer/SKILL.md`) before committing significant changes, and record handoffs in `docs/handoffs/`.
   - **Secrets Hygiene:** Never print or commit private keys or keystore passwords.

---

## 2. Architecture & What Is Built and Verified

### A. Smart Contracts & ZK Circuits (`contracts/`, `circuits/`)
- **`contracts/src/ConfidentialDealVault.sol`**:
  - One-tx 6-decimal QUSDC funding (`createAndFundDeal`) anchoring `dealRoot` + opaque leg commitments + per-leg approval thresholds.
  - Scoped `AuthorityMandate` (`legMask` bitmask, `maxAmount`, `spentAmount`, `expiresAt`, instant `revokeMandate`). `maxAmount` applies to claims only; JoinSplit amounts are private.
  - `approveTransfer(dealId, legIndex, transferDigest)`: approvals are per transfer. Each approval covers one exact transfer digest (`joinSplitApprovalDigest` or `claimApprovalDigest`). A signer approves a digest once. Distinct signers per leg are capped at 16 across all of the leg's transfers. Revoking a mandate invalidates that signer's earlier approvals, and so does re-granting it after a revoke or expiry. Re-granting an active mandate leaves earlier approvals in place. Removed: `approveLeg`, `LegApproved`, `ConfidentialNoteCreated`, `getLegApprovalCount`, and the non-ZK `transferConfidentialNote`.
  - `claimToStealth` & gasless EIP-712 `claimToStealthBySig` (ERC-5564-style one-time stealth payout).
  - `transferConfidentialNoteWithZKProof` (PLONK, 1-in-2-out JoinSplit, the only note split) emitting `NoteSpent` + 2× `EncryptedNoteCreated`, **0** ERC-20 `Transfer` logs).
  - `claimWithZKProof` (`IZKVerifier` slot) & `refundExpiredDeal`.
- **ZK Circuits (`circuits/`):**
  - `deal_claim.circom` -> `DealClaimPlonkVerifier.sol` / `ZKDealVerifierAdapter.sol` (PLONK; the earlier Groth16 verifier is historical)
  - `joinsplit.circom` -> `JoinSplitPlonkVerifier.sol` / `JoinSplitVerifierAdapter.sol`
  - Local artifacts in `circuits/build/` (only the verification keys and verifiers are in git): PLONK keys `joinsplit_plonk.zkey` and `deal_claim_plonk.zkey`, witness generators in `joinsplit_js/` and `deal_claim_js/`, and the historical Groth16 `*_final.zkey` files.
- **Trusted setup:** PLONK keys come from the public PSE Perpetual Powers of Tau (`circuits/build/ppot_0080_15.ptau`, sha256 `4a8eb5a754ed4710d6ad603c2e1a89c72325a448e4474f8694d2c71c7c272f3d`). snarkjs transcript verification passed (`Powers of Tau Ok!`). PLONK needs no circuit-specific ceremony, so the earlier single-operator Groth16 phase 2 is off the live path.
- **Verification:** `cd <repo>/contracts && forge test` (default profile) -> **73/73 passing**: ApprovalBinding 12, ConfidentialDealVault 14, Hardening 14, PlonkVerifiers 14, RedTeamFixes 16 (70 unit), and invariants 3 (`invariant_ValueConservation`, `invariant_NullifierNeverDoubleSpent`, `invariant_RevokedMandateNeverSettles`). `forge build --sizes`: ConfidentialDealVault runtime 12,614 bytes (limit 24,576); DealClaimPlonkVerifier 6,910; JoinSplitPlonkVerifier 7,140. No `PUSH0` in any of the three.

### B. Live QIE Testnet (`1983`) Deployment & Proofs
- **Current deployment (second 2026-11-28 redeploy).** Full record: [`TESTNET-1983-REDEPLOY-2026-11-28-2.md`](TESTNET-1983-REDEPLOY-2026-11-28-2.md). The first 2026-11-28 deployment is superseded (see below).
  - `ConfidentialDealVault`: `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b`
  - `MockQUSDC` (6 decimals): `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e`
  - `DealClaimPlonkVerifier`: `0xce76b666A5D823C4AA317fbe389Ed0959D585452`; `ZKDealVerifierAdapter`: `0x1626Bf99Be5163864fFEB002ef856E0b7b39b9F6`
  - `JoinSplitPlonkVerifier`: `0x1e7e99e8c1baf6B3c826d2fCA9e7b0dAd09e31a7`; `JoinSplitVerifierAdapter`: `0x0502947102a99Ce534410C9C46E4F9dc3AE2d654`
  - Blockscout verification: **pending**. Approved 2026-11-28. The explorer does not yet index the creation blocks (`10029418`, `10029419`), and it returns `is_contract: false` for all six addresses, so nothing is published.
- **Live flows on this deployment, all four passing (exit 0):**
  - Rehearsal (`api/scripts/testnet-rehearsal.ts`): fund `0x5bfeedb6c70e76c190939190413dd0dbe494acff305c6d8c63f8eed7d750c32f`; relayed stealth claim `0xfd33488bf8e55d60f9469a01b1f0243437b7a7c6701a354e6afb6a0cb220961d`; the API JoinSplit relay returns HTTP 409 for the API deal.
  - Five-wallet business flow (`api/scripts/business-flow-import-export.ts`): fund `0xac89b4ae9186b3db605262de9d19698bde89ae55927b560a86a5fa4ef4b6ea99`; leg 0 and leg 1 settled by stealth claims (`0x763ff7d47dc8519e988a44c187c4ea21abff72a6b7f05b466467c2959cc510b9`, `0x8f4ff65b23a9dcb6b40e4a0f4f143c3682a193e13128e222c84c5520cd1402ae`); auditor dossier `PARTIALLY_SETTLED` (leg 2 open).
  - `scripts/testnet-e2e.mjs`: relayed claim `0xcc01e909ff3baaafab9202672a0832264fe3b1a128a790f86a7f24d9863d7433`; PLONK ZK claim `0xd19101e0e7c6c05c997296f263ff988cfb8ef8563b96ffb5d2f6475ea7af4769`.
  - `scripts/testnet-joinsplit-e2e.mjs`: JoinSplit `0x0a7b38157281b6e689b2fe71f58c24642ad982c0c3e702a56646959e4bbd4412` (0 ERC-20 `Transfer` logs; the subcontractor decrypts 6,000.000000 QUSDC).
  - Cross-party isolation: `freight.qie` reading the leg 0 receipt returns HTTP 403; an outsider `GET /api/deals/:id/view` returns HTTP 404.
- **Deployer:** `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303`, keystore `~/.foundry/keystores/qie-deployer`, password file `~/.foundry/.qie-deployer-pass` (never printed or committed). Balance: 1.444 QIE on 1983 after the second redeploy and its flows; **0 QIE on 1990** (checked 2026-11-28).
- **Superseded (do not use):** the first 2026-11-28 deployment (vault `0xF72c9FaFabb8874269040FBb59b69FA685Eca365`), the 2026-11-26 redeploy (vault `0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8`, MockQUSDC `0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09`) and the first deployment (vault `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`). Their records are kept as history.

### C. Business & Compliance API (`api/`)
- **Runtime:** Fastify + TypeScript + Node 24 built-in `node:sqlite` (`DatabaseSync` via `createRequire` — note: `better-sqlite3` was removed because it crashed Vitest workers). PostgreSQL is used when `DATABASE_URL` is set (`pg.Pool` in `api/src/db/client.ts`, schema migrations in `api/src/db/migrations.ts`).
- **Implemented Modules:**
  - `api/src/auth/apiKeyService.ts` & `dualFactorAuth.ts`: SHA-256 hashed dynamic keys, org-scoped `ORG_ADMIN | OPERATOR | AUDITOR | ERP_SERVICE` RBAC, EIP-191 signature over `QIE-DEAL-API:METHOD:url:timestamp:nonce:bodySha256` + `auth_nonces` replay check (runs before RBAC).
  - `api/src/middleware/rateLimiter.ts`: Pre-auth IP + per-key throttling (`429 Retry-After`) with expired-bucket pruning.
  - `api/src/services/qieIdService.ts`: `.qie` business establishment (`POST /api/orgs/establish`, `GET /api/qie-id/:qieId`), `409` anti-hijacking, automatic `actorQieId` resolution & consistency checks on deal creation. Payouts need operator verification: `POST /api/qie-id/:qieId/verify` (caller must be in `QIE_VERIFIER_ADDRESSES`); a leg whose `actorQieId` is unregistered or unverified returns `400 QIE ID <id> is not established and operator-verified` on the JSON and pain.001 routes. On x402 the payer gets only `400 Invalid deal legs`, and the payment is released. Verifiers cannot verify their own IDs (`403 Verifiers cannot verify their own QIE ID`). Deals are capped at 255 legs (legIndex 0 to 254).
  - `api/src/services/dealService.ts` & `receiptService.ts`: Idempotent `POST /api/deals`, paginated `GET /api/deals`, `GET /api/deals/:id`, `POST /api/deals/:id/cancel`, role-scoped `GET /api/deals/:id/view` (field redaction + `encryptedTermsBlob` + stealth envelope), verifiable JSON & ISO 20022 `camt.054` XML receipts.
  - `api/src/adapters/pain001Parser.ts`: ISO 20022 `pain.001` XML parser (`POST /api/deals/from-pain001`, 6-decimal `BigInt`, 512KB cap, case-insensitive DTD/ENTITY XXE rejection).
  - `api/src/services/complianceService.ts`: 4-layer compliance (sanctions/denylist, deal caps, FATF Travel Rule `>= 1,000 QUSDC`, QIE Pass KYC gate across originator/actors/approvers/observers), append-only `audit_events`, scoped `GET /api/compliance/deals/:id/audit-trail` & `/report`.
  - `api/src/services/chainSyncService.ts`, `adapters/evmRelayerAdapter.ts`, `services/webhookService.ts`: Atomic event reconciliation (`pollVaultEvents` aligned to exact `IConfidentialDealVault` ABI), gasless relayer (`/relay-claim`; `/joinsplit` returns `409` for API-created deals, because the relay is off and API legs use keccak256 commitments that the JoinSplit circuit cannot prove), SSRF-hardened HMAC-SHA256 webhooks (`POST/GET/DELETE /api/webhooks`).
  - `api/src/middleware/x402.ts`: Opt-in HTTP `402` pay-per-deal endpoint (`POST /api/x402/deals`). It is off unless `x402Config` is set, and the shipped server does not set it, so the route returns 503 with `StaticX402Verifier`, `EvmX402Verifier` (EIP-191 payer signature + QUSDC `Transfer` log check), and `x402_payments` replay table. Leg errors return only `400 Invalid deal legs`, and the payment is released for reuse.
  - `api/src/routes/openapi.ts` (`/openapi.json`, `/docs`) & `api/src/db/client.ts` and `api/src/db/migrations.ts` (SQLite and Postgres clients, schema migrations).
- **Verification:** `cd <repo>/api && npm test && npm run typecheck && npm run build` -> **34 test files: 356/356 tests on SQLite; `npm run test:pg` (embedded PostgreSQL) 34 files, 363/363; typecheck and build exit 0**.

### D. SDK (`sdk/` — `charta-sdk`) & MCP Server (`mcp/` — `@charta/mcp-server`)
- **`sdk/` (`charta-sdk`):** `ChartaClient` (`QieDealClient` alias), `encryptEnvelope`/`decryptEnvelope` (ECDH + AES-256-GCM), `deriveStealthPrivateKey`, `verifyMerkleProof`, `verifyWebhookSignature`, `createDealWithX402`.
  - **Verification:** `cd <repo>/sdk && npm test && npm run typecheck && npm run build` -> **3 test files: 18/18 tests passing; typecheck (both tsconfigs) and build exit 0**.
- **`mcp/` (`@charta/mcp-server`):** Stdio JSON-RPC 2.0 MCP server exposing 10 Charta tools (`charta_establish_business`, `charta_resolve_qie_id`, `charta_create_deal`, `charta_list_deals`, `charta_get_deal`, `charta_get_scoped_view`, `charta_get_receipt`, `charta_ingest_pain001`, `charta_compliance_report`, `charta_qiedex_quote`).
  - **Verification:** `cd <repo>/mcp && npm test && npm run typecheck && npm run build` -> **2 test files: 5/5 tests passing; typecheck and build exit 0**.
- **Docs:** `PRODUCT.md`, `README.md`, `docs/DEVELOPER-GUIDE.md`, `docs/COMPLIANCE-ARCHITECTURE.md`, and `docs/handoffs/*.md`.

---

## 3. Remaining Tasks to Complete the Build

1. **QIE Mainnet (`1990`) Deployment & Blockscout Verification (blocked; ask the user before any mainnet action):**
   - **Done:** PSE power-15 transcript verification passed (`Powers of Tau Ok!`, exit 0).
   - **Blocker:** Deployer `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` holds `0 QIE` on Mainnet (`1990`), checked 2026-11-28. Re-check with `cast balance 0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303 --rpc-url https://rpc1mainnet.qie.digital` before any broadcast.
   - Then deploy `ConfidentialDealVault` with the PLONK verifiers (`DealClaimPlonkVerifier.sol`, `JoinSplitPlonkVerifier.sol`) as constructor arguments via `contracts/script/DeployQIE.s.sol` pointing to **real Mainnet `QUSDC`** (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`) with `evm_version = "paris"` and dynamic EIP-1559 gas.
   - Verify all deployed contracts on Mainnet Blockscout (`--chain-id 1990 --verifier blockscout --verifier-url "https://mainnet.qie.digital/api/"`).
   - Run a small Mainnet smoke test (e.g. `1.00 QUSDC` deal) if Mainnet `QUSDC` is available.

2. **Hackathon Submission Pack (`README.md` + Demo Script):**
   - Update `README.md` with:
     - Live Mainnet (`1990`) & Testnet (`1983`) verified contract addresses and explorer links. The second `1983` redeploy (2026-11-28) is not yet verified on Blockscout. The explorer does not yet index its creation blocks.
     - Side-by-side 5-wallet Import/Export showcase (`acme.qie`, `supplier.qie`, `freight.qie`, `qa.qie`, `auditor.qie`) and the 3-step vault privacy model.
     - Reproducible 3-minute judge demo script (`api/scripts/business-flow-import-export.ts`, `charta-sdk`, `/docs`, `@charta/mcp-server`).

3. **Optional (Only If Explicitly Requested by User):**
   - Wire `ui/src/App.tsx` to the live Fastify API + QIE Mainnet/Testnet vault (do **not** touch `ui/` unless user lifts the *"dont touch ui"* constraint). The current UI is a static demo with mock data.
   - Run a live Testnet (`1983`) `EvmX402Verifier` check against a real `MockQUSDC` transfer + EIP-191 signature.
   - Publish `charta-sdk` to npm.

---

## 4. One-Line Whole-Repo Verification Command
```bash
cd <repo>/contracts && forge test \
  && cd <repo>/api && npm test && npm run typecheck && npm run build \
  && cd <repo>/sdk && npm test && npm run typecheck && npm run build \
  && cd <repo>/mcp && npm test && npm run typecheck && npm run build \
  && cd <repo>/ui && npm run build
```

---

## 5. Residual Risks and Open Decisions

See [`RESIDUAL-RISK-2026-11-28.md`](RESIDUAL-RISK-2026-11-28.md) for the full list and the decisions still open.
