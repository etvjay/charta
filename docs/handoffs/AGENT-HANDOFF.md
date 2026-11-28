# Charta — Full Agent Handoff Document

**Date:** 2026-11-28  
**Repo:** `/home/ubuntu/qie` (`master` branch, HEAD `a973b2e` prior to this handoff)  
**Product Name:** **Charta** — *Zero-Leakage Multiparty Deal Settlement on QIE*  
**Subtitle:** *Confidential multiparty deal sheets on one shared transaction.*  
**Target Event:** QIE Hackathon 3.0 (Mainnet Edition) — Deadline **23:59 CET, Nov 30, 2026**  
**Tracks:** **Commerce & Real World** (primary) · **DeFi & Financial Infrastructure** (secondary)

---

## 1. Mandatory Rules & User Constraints (READ FIRST)

1. **Superpowers Workflow Gate (`/home/ubuntu/.gemini/GEMINI.md`):**
   - Always read and follow `/home/ubuntu/.gemini/config/plugins/superpowers/skills/using-superpowers/SKILL.md` first.
   - Apply `test-driven-development` (RED -> watch fail -> minimal GREEN) for new features/bugfixes, `systematic-debugging` for bugs/failures, `writing-plans`/`executing-plans` for multi-step work, and `verification-before-completion` (run full verification command **after** final edit) before claiming anything passes.
2. **Project Environment Rules (`/home/ubuntu/qie/SKILL.md`):**
   - **Solidity:** Pin `solc 0.8.24` and `evm_version = "paris"` (**NO `PUSH0`** — QIE V3 reverts on Shanghai+ `PUSH0`).
   - **QUSDC (Mainnet `1990`):** `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, **`6` decimals** (`1 QUSDC = 1_000_000`). **No EIP-2612 `permit`** — always use standard `approve` + `transferFrom`.
   - **Gas / Fees:** Always use dynamic EIP-1559 Type-2 fee estimation; never hardcode Testnet gas (`7` wei) onto Mainnet (`1+ gwei`).
   - **RPCs:**
     - Mainnet (`1990`): `https://rpc1mainnet.qie.digital` (fallbacks `rpc2mainnet`..`rpc5mainnet`) · Blockscout `https://mainnet.qie.digital/api/`
     - Testnet (`1983`): `https://rpc4testnet.qie.digital` (`rpc1testnet` timed out previously; fallbacks `rpc2/3/5/6testnet`) · Blockscout `https://testnet.qie.digital/api/`
   - **UI Constraint:** User explicitly instructed **"dont touch ui"** — do **not** edit `/home/ubuntu/qie/ui/` unless the user explicitly asks to wire or modify the frontend.
   - **Red-Team Review Gate:** Use `qie-redteam-reviewer` (`skills/qie-redteam-reviewer/SKILL.md`) before committing significant changes, and record handoffs in `docs/handoffs/`.
   - **Secrets Hygiene:** Never print or commit private keys or keystore passwords.

---

## 2. Architecture & What Is Built and Verified

### A. Smart Contracts & ZK Circuits (`contracts/`, `circuits/`)
- **`contracts/src/ConfidentialDealVault.sol`**:
  - One-tx 6-decimal QUSDC funding (`createAndFundDeal`) anchoring `dealRoot` + opaque leg commitments + per-leg `M-of-N` approval thresholds.
  - Scoped `AuthorityMandate` (`legMask` bitmask, `maxAmount`, `spentAmount`, `expiresAt`, instant `revokeMandate`).
  - `approveLeg` (enforces `M-of-N` threshold, blocks duplicate signers).
  - `claimToStealth` & gasless EIP-712 `claimToStealthBySig` (ERC-5564-style one-time stealth payout).
  - `transferConfidentialNote` & Groth16 `transferConfidentialNoteWithZKProof` (1-in-2-out JoinSplit internal confidential note split emitting `NoteSpent` + 2× `EncryptedNoteCreated`, **0** ERC-20 `Transfer` logs).
  - `claimWithZKProof` (`IZKVerifier` slot) & `refundExpiredDeal`.
- **ZK Circuits (`circuits/`):**
  - `deal_claim.circom` -> `Groth16DealVerifier.sol` / `ZKDealVerifierAdapter.sol`
  - `joinsplit.circom` -> `JoinSplitVerifier.sol` / `JoinSplitVerifierAdapter.sol`
  - Compiled artifacts exist locally in `circuits/build/` (`joinsplit_js/joinsplit.wasm`, `joinsplit_final.zkey`, `deal_claim_final.zkey`).
- **Verification:** `cd /home/ubuntu/qie/contracts && forge test` -> **14/14 unit/red-team tests + 3/3 invariant suites (`384,000` calls, `0` reverts/violations)**.

### B. Live QIE Testnet (`1983`) Deployment & Proofs
- **Deployer Keystore:** `/home/ubuntu/.foundry/keystores/qie-deployer` (address `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303`; password file `/home/ubuntu/.foundry/.qie-deployer-pass`).
- **`ConfidentialDealVault` (Blockscout-verified):** `0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8`
- **`MockQUSDC` (6 decimals):** `0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09`
- **Verified 5-Wallet Import/Export Business Flow (`api/scripts/business-flow-import-export.ts`):**
  - One-tx funding (`100.00 MockQUSDC`): `0xf633f6943ac7eb64599a205a342ddaab30de574e5ef71c64b6c90af66a343dee`
  - `2-of-2` multi-approver release (`qa.qie` + `acme.qie` on Leg 0): `0xd7e36d3c1c99faae09f1c3262094fba76224d02941afee9509f65dbfbd6a6f33`
  - Leg 0 relayed stealth claim (`70.00 MockQUSDC`): `0x3608bae5aca7ff5fcf6ae524643765c0387ff9dc67e2837f683ceec3b17ed916`
  - Leg 1 Groth16 JoinSplit (`20.00 -> 15.00 + 5.00` encrypted notes): `0x675d88c10e06b083fc5e5fd5bddb0f27e9876832815caace71f399fd0c5e7ef5`
  - Cross-party isolation (`freight.qie` -> Leg 0 receipt = `HTTP 403`), `963`-byte ISO 20022 `camt.054` XML, and `charta-compliance-v1` dossier (`totalAmountBaseUnits: REDACTED`).

### C. Business & Compliance API (`api/`)
- **Runtime:** Fastify + TypeScript + Node 24 built-in `node:sqlite` (`DatabaseSync` via `createRequire` — note: `better-sqlite3` was removed because it crashed Vitest workers).
- **Implemented Modules:**
  - `api/src/auth/apiKeyService.ts` & `dualFactorAuth.ts`: SHA-256 hashed dynamic keys, org-scoped `ORG_ADMIN | OPERATOR | AUDITOR | ERP_SERVICE` RBAC, EIP-191 signature + timestamp + `auth_nonces` replay check (runs before RBAC).
  - `api/src/middleware/rateLimiter.ts`: Pre-auth IP + per-key throttling (`429 Retry-After`) with expired-bucket pruning.
  - `api/src/services/qieIdService.ts`: `.qie` business establishment (`POST /api/orgs/establish`, `GET /api/qie-id/:qieId`), `409` anti-hijacking, automatic `actorQieId` resolution & consistency checks on deal creation.
  - `api/src/services/dealService.ts` & `receiptService.ts`: Idempotent `POST /api/deals`, paginated `GET /api/deals`, `GET /api/deals/:id`, `POST /api/deals/:id/cancel`, role-scoped `GET /api/deals/:id/view` (field redaction + `encryptedTermsBlob` + stealth envelope), verifiable JSON & ISO 20022 `camt.054` XML receipts.
  - `api/src/adapters/pain001Parser.ts`: ISO 20022 `pain.001` XML parser (`POST /api/deals/from-pain001`, 6-decimal `BigInt`, 512KB cap, case-insensitive DTD/ENTITY XXE rejection).
  - `api/src/services/complianceService.ts`: 4-layer compliance (sanctions/denylist, deal caps, FATF Travel Rule `>= 1,000 QUSDC`, QIE Pass KYC gate across originator/actors/approvers/observers), append-only `audit_events`, scoped `GET /api/compliance/deals/:id/audit-trail` & `/report`.
  - `api/src/services/chainSyncService.ts`, `adapters/evmRelayerAdapter.ts`, `services/webhookService.ts`: Atomic event reconciliation (`pollVaultEvents` aligned to exact `IConfidentialDealVault` ABI), gasless relayer (`/relay-claim`, `/joinsplit`), SSRF-hardened HMAC-SHA256 webhooks (`POST/GET/DELETE /api/webhooks`).
  - `api/src/middleware/x402.ts`: Opt-in HTTP `402` pay-per-deal endpoint (`POST /api/x402/deals`) with `StaticX402Verifier`, `EvmX402Verifier` (EIP-191 payer signature + QUSDC `Transfer` log check), and `x402_payments` replay table.
  - `api/src/routes/openapi.ts` (`/openapi.json`, `/docs`) & `api/src/db/store.ts` (`IDealStore`, `SqliteDealStore`, `PostgresDealStore`).
- **Verification:** `cd /home/ubuntu/qie/api && npm test && npm run typecheck && npm run build` -> **5/5 test files (`19/19` tests) passing**.

### D. SDK (`sdk/` — `charta-sdk`) & MCP Server (`mcp/` — `@charta/mcp-server`)
- **`sdk/` (`charta-sdk`):** `ChartaClient` (`QieDealClient` alias), `encryptEnvelope`/`decryptEnvelope` (ECDH + AES-256-GCM), `deriveStealthPrivateKey`, `verifyMerkleProof`, `verifyWebhookSignature`, `createDealWithX402`.
  - **Verification:** `cd /home/ubuntu/qie/sdk && npm test && npm run typecheck && npm run build` -> **1/1 test file (`2/2` tests) passing**.
- **`mcp/` (`@charta/mcp-server`):** Stdio JSON-RPC 2.0 MCP server exposing 10 Charta tools (`charta_establish_business`, `charta_resolve_qie_id`, `charta_create_deal`, `charta_list_deals`, `charta_get_deal`, `charta_get_scoped_view`, `charta_get_receipt`, `charta_ingest_pain001`, `charta_compliance_report`, `charta_qiedex_quote`).
  - **Verification:** `cd /home/ubuntu/qie/mcp && npm test && npm run typecheck && npm run build` -> **1/1 test file (`1/1` test) passing**.
- **Docs:** `PRODUCT.md`, `README.md`, `docs/DEVELOPER-GUIDE.md`, `docs/COMPLIANCE-ARCHITECTURE.md`, and `docs/handoffs/*.md`.

---

## 3. Remaining Tasks to Complete the Build

1. **QIE Mainnet (`1990`) Deployment & Blockscout Verification (CRITICAL FOR HACKATHON):**
   - **Precondition:** Deployer `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` had `0 QIE` on Mainnet (`1990`). Confirm balance via `cast balance 0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303 --rpc-url https://rpc1mainnet.qie.digital` before broadcasting.
   - Deploy `ConfidentialDealVault` + `Groth16DealVerifier` / `ZKDealVerifierAdapter` + `JoinSplitGroth16Verifier` / `JoinSplitVerifierAdapter` via `contracts/script/DeployQIE.s.sol` pointing to **real Mainnet `QUSDC`** (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`) with `evm_version = "paris"` and dynamic EIP-1559 gas.
   - Verify all deployed contracts on Mainnet Blockscout (`--chain-id 1990 --verifier blockscout --verifier-url "https://mainnet.qie.digital/api/"`).
   - Run a small Mainnet smoke test (e.g. `1.00 QUSDC` deal) if Mainnet `QUSDC` is available.

2. **Hackathon Submission Pack (`README.md` + Demo Script):**
   - Update `README.md` with:
     - Live Mainnet (`1990`) & Testnet (`1983`) verified contract addresses and explorer links.
     - Side-by-side 5-wallet Import/Export showcase (`acme.qie`, `supplier.qie`, `freight.qie`, `qa.qie`, `auditor.qie`) and the 3-step vault privacy model.
     - Reproducible 3-minute judge demo script (`api/scripts/business-flow-import-export.ts`, `charta-sdk`, `/docs`, `@charta/mcp-server`).

3. **Optional (Only If Explicitly Requested by User):**
   - Wire `ui/src/App.tsx` to the live Fastify API + QIE Mainnet/Testnet vault (do **not** touch `ui/` unless user lifts the *"dont touch ui"* constraint).
   - Wire `pg.Pool` into `api/src/server.ts` when `DATABASE_URL` is set.
   - Run a live Testnet (`1983`) `EvmX402Verifier` check against a real `MockQUSDC` transfer + EIP-191 signature.
   - Publish `charta-sdk` to npm.

---

## 4. One-Line Whole-Repo Verification Command
```bash
cd /home/ubuntu/qie/contracts && forge test \
  && cd /home/ubuntu/qie/api && npm test && npm run typecheck && npm run build \
  && cd /home/ubuntu/qie/sdk && npm test && npm run typecheck && npm run build \
  && cd /home/ubuntu/qie/mcp && npm test && npm run typecheck && npm run build \
  && cd /home/ubuntu/qie/ui && npm run build
```
