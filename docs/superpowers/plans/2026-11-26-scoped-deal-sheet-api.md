> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.

# Scoped Multiparty Deal Sheet API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the Scoped Multiparty Deal Sheet API with Hybrid Confidential Transfers on QIE V3 (Testnet `1983` rehearsal -> Mainnet `1990` deployment for QIE Hackathon 3.0).

**Architecture:** A three-layer vertical slice: (1) `ConfidentialDealVault.sol` holds 6-decimal QUSDC escrow, anchors `dealRoot` + opaque note commitments, enforces EIP-712 `AuthorityMandate` caps/expiries/revocations and optional per-leg M-of-N thresholds, and settles confidentially via stealth addresses, internal re-shielded note transfers, or a pluggable `IZKVerifier`; (2) a Fastify + SQLite Business API enforces dual-factor auth (API Key + EIP-191/712 wallet signature), projects role-scoped subtransaction views with field-level redaction, derives ECDH stealth envelopes & Merkle proofs, integrates optional QIE Pass HMAC + Mainnet QIEDEX swap helper, and exports verifiable JSON + ISO 20022 `pain.001`/`camt.054` XML/JSON receipts; (3) a Vite React UI connects via EIP-6963 (`me.qiewallet` / `window.qie`) for a 3-party live demo.

**Tech Stack:** Solidity `0.8.24` (`evm_version = "paris"`, Foundry `forge`/`cast`), TypeScript + Node `v24` (`fastify`, `better-sqlite3`, `ethers` v6, `vitest`), Vite + React + TypeScript.

**Spec:** [`PRODUCT.md`](../../../PRODUCT.md) and [`SKILL.md`](../../../SKILL.md) (grounded in [`docs/research/qie-environment.md`](../../research/qie-environment.md)).

---

## Global Constraints

- `solc_version = "0.8.24"`, `evm_version = "paris"`, `optimizer = true`, `optimizer_runs = 200` (no `PUSH0` opcodes).
- QIE Mainnet: Chain ID `1990` (`0x7c6`), primary RPC `https://rpc1mainnet.qie.digital`, explorer `https://mainnet.qie.digital/api/`.
- QIE Testnet: Chain ID `1983` (`0x7bf`), verified RPC `https://rpc4testnet.qie.digital`, explorer `https://testnet.qie.digital/api/`.
- QUSDC (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` on `1990` only) has **6 decimals** (`1 QUSDC = 1_000_000`) and **no EIP-2612 `permit`**. Use `MockQUSDC` (6 decimals) on `1983`.
- Always use dynamic EIP-1559 Type-2 fees; never hardcode testnet fee constants (`7 wei`) into mainnet scripts (`1+ gwei`).
- QIE Wallet discovery: EIP-6963 (`rdns: "me.qiewallet"`) or `window.qie`; handle `accountsChanged([])` (no `disconnect` event) and `4902` hidden-testnet state.
- Secrets (`QIE_PASS_SECRET`, API keys, deployer keys) remain strictly server-side / encrypted keystore (`cast wallet`). Never commit `.env` or keys.
- **Per-Task Record & Handoff:** After completing **each task or run**, invoke the `qie-redteam-reviewer` subagent to red-team and verify the implementation with live command/chain evidence, fix any `CHANGES_REQUESTED` findings, and write a structured record and handoff file at `docs/handoffs/TASK-<N>.md` (recording files created/modified, interfaces produced, exact commands run, observed test/verification results, reviewer verdict, and handoff state for the next task) before starting the next task.

## Review Focus

1. **Cross-party & field-level redaction leak (`INV-4`):** Party B requests `GET /api/deals/:id/view` or `/receipt` (JSON or ISO XML) for Party A's leg, or attempts to read redacted fields (unit price, margin) -> API must strip redacted fields and return `403` on unauthorized leg access. *(Pinned in Task 4 & Task 5).*
2. **Double-spend, nullifier replay & M-of-N duplicate vote (`INV-2`, `INV-3`):** Re-submitting a spent `nullifier` or having the same signer approve twice to satisfy `M-of-N` -> contract must revert (`NullifierAlreadySpent` / `DuplicateSignerApproval`). *(Pinned in Task 2 & Task 3).*
3. **Mandate cap/expiry/revocation race (`INV-3`):** Actor attempts to settle `amount > mandate.maxAmount`, unauthorized `legMask`, after `expiresAt`, or after `revokeMandate` -> contract must revert. *(Pinned in Task 2 & Task 3).*
4. **6-decimal precision mismatch:** Passing `1e18`-scaled amounts to QUSDC -> Fastify JSON Schema and contract tests enforce 6 decimals (`1_000_000`). *(Pinned in Task 1 & Task 4).*
5. **Idempotency key collision & dual-factor auth bypass:** Missing API key or invalid EIP-191/712 signature -> `401`; re-using `Idempotency-Key` with mismatched payload -> `422`. *(Pinned in Task 4).*

---

### Task 1: Foundry Environment & `ConfidentialDealVault` Core

**Files:**
- Modify: `contracts/foundry.toml`
- Create: `contracts/src/interfaces/IZKVerifier.sol`
- Create: `contracts/src/interfaces/IConfidentialDealVault.sol`
- Create: `contracts/src/ConfidentialDealVault.sol`
- Create: `contracts/src/mocks/MockQUSDC.sol`
- Test: `contracts/test/ConfidentialDealVault.t.sol`

**Interfaces:**
- Produces: `IZKVerifier` (`verifyProof(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool)`), `IConfidentialDealVault` (`createAndFundDeal`, `Deal`, `DealFunded`), `MockQUSDC` (6-decimal ERC-20).

- [ ] **Step 1: Configure `contracts/foundry.toml` with `solc 0.8.24`, `paris`, optimizer `200`, and QIE RPC endpoints**
- [ ] **Step 2: Write failing unit tests in `contracts/test/ConfidentialDealVault.t.sol`**
  - `test_CreateAndFundDeal_StoresRootCommitmentsAndTransfersQUSDC()`
  - `test_CreateAndFundDeal_RevertsOnZeroAmountOrEmptyCommitments()`
  - `test_CreateAndFundDeal_RevertsOnDuplicateDealId()`
- [ ] **Step 3: Run `forge test --match-path test/ConfidentialDealVault.t.sol` and verify FAIL**
- [ ] **Step 4: Implement `MockQUSDC.sol`, `IZKVerifier.sol`, `IConfidentialDealVault.sol`, and `ConfidentialDealVault.sol` core (`createAndFundDeal` with CEI + reentrancy guard)**
- [ ] **Step 5: Run `forge test --match-path test/ConfidentialDealVault.t.sol` and verify PASS**
- [ ] **Step 6: Commit** (`feat(contracts): add ConfidentialDealVault core, IZKVerifier, and MockQUSDC`)

---

### Task 2: Scoped Authority, M-of-N Approvals & Hybrid Confidential Settlement

**Files:**
- Modify: `contracts/src/interfaces/IConfidentialDealVault.sol`
- Modify: `contracts/src/ConfidentialDealVault.sol`
- Create: `contracts/src/mocks/MockZKVerifier.sol`
- Test: `contracts/test/ConfidentialDealVault.t.sol`

**Interfaces:**
- Consumes: `Deal`, `commitments`, `IZKVerifier` from Task 1.
- Produces: `grantMandate`, `revokeMandate`, `approveLeg`, `claimToStealth`, `transferConfidentialNote`, `claimWithZKProof`, `setZKVerifier`, `refundExpiredDeal`.

- [ ] **Step 1: Write failing unit & red-team tests in `contracts/test/ConfidentialDealVault.t.sol`**
  - `test_ApproveLeg_EnforcesMofNThresholdAndBlocksDuplicateSigner()` *(Review Focus #2)*
  - `test_ClaimToStealth_VerifiesCommitmentMandateAndPaysStealthAddress()`
  - `test_ClaimToStealth_RevertsOnNullifierReplay()` *(Review Focus #2)*
  - `test_ClaimToStealth_RevertsOnExceedingMandateCapOrWrongLegMask()` *(Review Focus #3)*
  - `test_ClaimToStealth_RevertsAfterRevokeMandateOrExpiry()` *(Review Focus #3)*
  - `test_TransferConfidentialNote_SplitsNoteWithoutExternalERC20Transfer()`
  - `test_ClaimWithZKProof_DelegatesToPluggableIZKVerifier()`
  - `test_RefundExpiredDeal_ReturnsUnspentBalanceOnlyAfterExpiry()`
- [ ] **Step 2: Run `forge test --match-path test/ConfidentialDealVault.t.sol` and verify FAIL**
- [ ] **Step 3: Implement `AuthorityMandate`, M-of-N `approveLeg`, `revokeMandate`, `claimToStealth`, `transferConfidentialNote`, `claimWithZKProof`, and `refundExpiredDeal`**
- [ ] **Step 4: Run `forge test --match-path test/ConfidentialDealVault.t.sol` and verify PASS**
- [ ] **Step 5: Commit** (`feat(contracts): add M-of-N scoped mandates, stealth claims, and ZK verifier hook`)

---

### Task 3: Foundry Invariant Fuzzing & Adversarial Red-Team Suite

**Files:**
- Create: `contracts/test/handlers/DealVaultHandler.sol`
- Create: `contracts/test/ConfidentialDealVault.invariant.t.sol`

**Interfaces:**
- Consumes: `ConfidentialDealVault`, `MockQUSDC` from Tasks 1–2.

- [ ] **Step 1: Write `DealVaultHandler.sol` (bounded actor actions: `fundDeal`, `grantMandate`, `revokeMandate`, `approveLeg`, `claimToStealth`, `transferConfidentialNote`, `refundExpiredDeal`, `warpTime`)**
- [ ] **Step 2: Write `ConfidentialDealVault.invariant.t.sol` asserting `INV-1` through `INV-5`**
- [ ] **Step 3: Run `forge test --match-path test/ConfidentialDealVault.invariant.t.sol -vvv` and verify PASS**
- [ ] **Step 4: Commit** (`test(contracts): add stateful invariant fuzzing and red-team handlers`)

---

### Task 4: Business API — Fastify, SQLite, Dual-Factor Auth & Scoped Views

**Files:**
- Modify: `api/package.json` (configure `fastify`, `better-sqlite3`, `ethers`, `vitest`)
- Create: `api/src/domain/types.ts`
- Create: `api/src/db/sqlite.ts`
- Create: `api/src/auth/dualFactorAuth.ts`
- Create: `api/src/crypto/stealth.ts`
- Create: `api/src/crypto/merkle.ts`
- Create: `api/src/services/dealService.ts`
- Create: `api/src/routes/deals.ts`
- Test: `api/test/scopedView.test.ts`

**Interfaces:**
- Produces: `DealService` (`createDeal`, `getScopedView`, `recordApproval`), `verifyDualFactorAuth`, `deriveStealthAddress`, `buildDealMerkleTree`, Fastify `/api/deals` routes.

- [ ] **Step 1: Write failing tests in `api/test/scopedView.test.ts`**
  - `it("enforces dual-factor auth (API Key + EIP-191/712 signature) and returns 401 on invalid auth")` *(Review Focus #5)*
  - `it("projects only authorized legs and strips redacted fields (unitPrice, margin) per role")` *(Review Focus #1)*
  - `it("rejects unauthorized actor with 403 Forbidden")` *(Review Focus #1)*
  - `it("enforces 6-decimal QUSDC integer amounts via Fastify JSON schema")` *(Review Focus #4)*
  - `it("returns cached deal on idempotent retry and 422 on payload mismatch")` *(Review Focus #5)*
  - `it("derives valid ECDH stealth address and verifies Merkle inclusion proof")`
- [ ] **Step 2: Run `npm test` in `api/` and verify FAIL**
- [ ] **Step 3: Implement SQLite schema, dual-factor auth, stealth/Merkle crypto, `DealService` with field-level redaction, and Fastify routes**
- [ ] **Step 4: Run `npm test && npm run typecheck` in `api/` and verify PASS**
- [ ] **Step 5: Commit** (`feat(api): add Fastify + SQLite scoped view engine, field redaction, and dual-factor auth`)

---

### Task 5: Business API — Verifiable Receipts, ISO 20022 XML/JSON, QIE Pass & QIEDEX Adapters

**Files:**
- Create: `api/src/adapters/qiePassAdapter.ts`
- Create: `api/src/adapters/qiedexAdapter.ts`
- Create: `api/src/adapters/iso20022Exporter.ts`
- Create: `api/src/services/receiptService.ts`
- Create: `api/src/server.ts`
- Test: `api/test/receiptAndRedteam.test.ts`

**Interfaces:**
- Consumes: `DealService`, `merkle.ts` from Task 4.
- Produces: `ReceiptService` (`generateScopedReceipt`, `exportIsoXml`, `exportIsoJson`), `QiePassAdapter` (optional HMAC-SHA256 client), `QiedexAdapter` (Mainnet `QIE -> QUSDC` quote/swap calldata helper).

- [ ] **Step 1: Write failing tests in `api/test/receiptAndRedteam.test.ts`**
  - `it("generates verifiable JSON receipt + ISO 20022 camt.054/pain.001 XML & JSON scoped to authorized leg")`
  - `it("blocks Party B from fetching Party A's receipt in JSON or XML (403)")` *(Review Focus #1)*
  - `it("computes QIE Pass HMAC-SHA256 signature and rejects dual identifier/partnerUserRef")`
  - `it("validates QIEDEX swap quote bounds and rejects >10% price impact without acceptHighImpact")`
- [ ] **Step 2: Run `npm test` in `api/` and verify FAIL**
- [ ] **Step 3: Implement `qiePassAdapter.ts`, `qiedexAdapter.ts`, `iso20022Exporter.ts`, `receiptService.ts`, and `server.ts`**
- [ ] **Step 4: Run `npm test && npm run typecheck && npm run build` in `api/` and verify PASS**
- [ ] **Step 5: Commit** (`feat(api): add ISO 20022 XML/JSON receipts, QIE Pass, and QIEDEX adapters`)

---

### Task 6: 3-Party Interactive Demo UI (Vite + React + QIE Wallet EIP-6963)

**Files:**
- Create: `ui/package.json`
- Create: `ui/src/wallet/qieWallet.ts`
- Create: `ui/src/App.tsx`

**Interfaces:**
- Consumes: `api/src/server.ts` REST endpoints (`/api/deals`, `/api/deals/:id/view`, `/api/deals/:id/receipt`, `/api/qiedex/quote`).

- [ ] **Step 1: Implement `qieWallet.ts` (EIP-6963 `me.qiewallet` discovery, `window.qie` fallback, `accountsChanged([])` disconnect handling, `4902` testnet-toggle guidance)**
- [ ] **Step 2: Implement `App.tsx` (3-role switcher: Originator / Supplier / Freight & Auditor showing scoped views, field redaction, M-of-N approval, stealth claim, and ISO XML/JSON receipt download)**
- [ ] **Step 3: Run `npm run build` in `ui/` and verify clean build**
- [ ] **Step 4: Commit** (`feat(ui): add 3-party scoped view and QIE Wallet Vite React demo`)

---

### Task 7: QIE Testnet (`1983`) Rehearsal & Mainnet (`1990`) Deployment + Verification

**Files:**
- Create: `contracts/script/DeployQIE.s.sol`
- Create: `.env.example`
- Create: `README.md`

- [ ] **Step 1: Write `DeployQIE.s.sol` (reads `QUSDC_ADDRESS` from env; deploys `MockQUSDC` only when `block.chainid == 1983`)**
- [ ] **Step 2: Rehearse on QIE Testnet (`https://rpc4testnet.qie.digital/`, chain `1983`) and verify on `https://testnet.qie.digital/api/` via Blockscout**
- [ ] **Step 3: Execute 1 end-to-end 3-party testnet deal + M-of-N approval + stealth claim + receipt verification**
- [ ] **Step 4: Deploy to QIE Mainnet (`https://rpc1mainnet.qie.digital/`, chain `1990`) with real QUSDC (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`), verify on `https://mainnet.qie.digital/api/`, and record verified contract address & tx hashes in `README.md`**
- [ ] **Step 5: Final verification (`forge test`, `npm test`, `npm run build`) and commit**
