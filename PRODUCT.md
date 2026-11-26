# PRODUCT.md — Charta (Zero-Leakage Multiparty Deal Settlement on QIE)

## 1. Product Identity & Hackathon Alignment
- **Name:** **Charta**
- **Title:** Charta — Zero-Leakage Multiparty Deal Settlement on QIE
- **Subtitle:** Confidential multiparty deal sheets on one shared transaction.
- **Tagline:** Coordinate multi-party B2B deals on one shared transaction without leaking margins, pricing, or unrelated terms to the wrong counterparty.
- **Primary Track:** **Commerce & Real World** (QIE Hackathon 3.0 · Mainnet Edition)
- **Secondary Track:** **DeFi & Financial Infrastructure**
- **Target Network:** QIE Mainnet (`chainId: 1990`) using **QUSDC** (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, 6 decimals), rehearsed on QIE Testnet (`chainId: 1983`) with a clearly labeled 6-decimal `MockQUSDC`.
- **Tech Stack:** Foundry (`solc 0.8.24`, `evm_version = "paris"`, optimizer `200`) + Fastify / TypeScript + SQLite (`better-sqlite3`) + Vite React TypeScript UI.

---

## 2. Problem & Core Mechanism
### Problem
B2B deal originators (importers, agencies, wholesale brokers, multi-vendor marketplaces) coordinate 3+ parties (buyer/originator, primary supplier, freight/customs or subcontractor, and finance approver/auditor) on a single commercial deal. Today they email manually redacted PDFs and track approvals in spreadsheets before sending separate bank wires—causing margin leaks, version drift, unauthorized approvals, and unverified receipts.

### Core Mechanism (Locked Requirements)
1. **One Deal Sheet / One Transaction:** A deal is represented by one canonical `DealSheet` (anchored on-chain by a `dealRoot` Merkle commitment) and funded once in QUSDC into `ConfidentialDealVault`. Mainnet buyers holding `QIE` can optionally use the **QIEDEX Swap API** (`api.dex.qie.digital`) helper to quote and construct an unsigned `QIE -> QUSDC` swap before funding.
2. **Subtransaction View / Scoped View (Leg + Field-Level Redaction):**
   - Each counterparty authenticates via **dual-factor auth** (API Key for ERP/business clients + EIP-191/712 wallet signature, optionally bound to `.qie` identity via QIE ID / QIE Pass adapter).
   - `GET /api/deals/:id/view` projects **only** the legs where that party is an `actor` or `observer`.
   - **Field-level redaction** within a leg allows hiding sensitive sub-fields (e.g., unit price, internal margin, upstream markup) while exposing only authorized fields (e.g., net payout total, delivery milestone, quantity) encrypted for the recipient's public key.
3. **Scoped Authority (Bitmask, Cap, Expiry, M-of-N, Instant Revocation):**
   - Every mandate binds `(dealId, actor, legMask, maxAmount, expiresAt, revoked)`.
   - **Optional per-leg M-of-N threshold:** Defaults to `1-of-1`, and supports `M-of-N` multi-approver thresholds (e.g., `2-of-3`: Buyer Finance + QA + Freight) before a high-value leg unlocks for settlement.
   - **Instant on-chain revocation:** Originator can call `revokeMandate` on-chain at any time before settlement.
4. **Privacy / Confidential Transfers (Hybrid Stealth + Commitment Pool + Pluggable `IZKVerifier`):**
   - **Shielded Note Commitments & Nullifiers:** Each leg is funded as an opaque note commitment `C_i = keccak256(abi.encode(dealId, legId, stealthAddress, amount, salt))` inside `ConfidentialDealVault`. Public chain observers see only the aggregate deal funding and opaque commitments—not per-leg terms or `.qie` identities.
   - **Stealth Address Settlement (ERC-5564-style ECDH):** Payouts settle to fresh one-time `stealthAddress` accounts derived from the recipient's viewing/spending pubkeys + an ephemeral pubkey in an encrypted note envelope, breaking on-chain linkability to the recipient's public `.qie` address.
   - **Confidential Internal Note Transfers:** Recipients can split or re-shield a note inside the vault (`transferConfidentialNote`) by consuming a nullifier and creating new commitments without external ERC-20 `Transfer` logs.
   - **Pluggable `IZKVerifier` Interface:** `ConfidentialDealVault` includes a clean `IZKVerifier` interface slot (and `claimWithZKProof` entrypoint) so a Groth16/Noir amount-hiding circuit can be attached post-hackathon without redeploying the vault state machine.
   - **Honesty Boundary:** Standard `claimToStealth` external ERC-20 withdrawal reveals the withdrawn `amount` in the ERC-20 `Transfer` log to the one-time stealth address; full external withdrawal amount-hiding requires plugging in the `IZKVerifier` circuit.
5. **Business API & Receipts:**
   - Fastify REST API with JSON Schema validation, `Idempotency-Key` enforcement, explicit state machine, and append-only audit records.
   - Per-party **Verifiable Receipts** containing Merkle inclusion proof + on-chain txHash/commitment/nullifier + **ISO 20022 `pain.001` / `camt.054` XML & JSON** export (strictly scoped to the caller's authorized legs).

---

## 3. System Boundaries & Architecture

| Layer | Responsibility | Authoritative State |
|---|---|---|
| **Smart Contract (`ConfidentialDealVault.sol`)** | Holds QUSDC escrow/shielded pool; anchors `dealRoot` & note commitments; enforces EIP-712 `AuthorityMandate`, per-leg M-of-N approvals, and `revokeMandate`; tracks `nullifiers`; executes `claimToStealth`, `transferConfidentialNote`, and pluggable `claimWithZKProof` via `IZKVerifier`; emits `DealFunded`, `MandateRevoked`, `LegApproved`, `NoteSpent`, `ConfidentialReceiptAnchored`. | **Authoritative** for custody, mandates, M-of-N approvals, commitments, nullifiers, and settlement finality. |
| **Business API (`api/` — Fastify + SQLite)** | Dual-factor auth (API Key + EIP-191/712 wallet signature); SQLite ACID persistence; **scoped subtransaction views + field-level redaction**; ECDH stealth envelopes & Merkle proofs; idempotency keys; verifiable JSON receipts + ISO 20022 `pain.001`/`camt.054` XML & JSON export; optional QIE Pass HMAC adapter & QIEDEX Mainnet swap helper. | **Authoritative** for off-chain commercial terms, redaction rules & scoped projections; **derived/cached** for on-chain status (reconciled via RPC). |
| **Demo UI (`ui/` — Vite + React + TS)** | Connects QIE Wallet (EIP-6963 `me.qiewallet` / `window.qie`); demonstrates a 3-party deal (*Originator*, *Supplier*, *Freight/Auditor*) side-by-side showing isolated scoped views, field redaction, M-of-N approval, stealth claim, and XML/JSON receipt verification. | Presentation only (zero signing secrets). |

---

## 4. State Machine & Security Invariants

### Deal & Leg Lifecycle
- **Deal States:** `DRAFT` → `FUNDED` → `PARTIALLY_SETTLED` → `SETTLED` (terminal) | `CANCELLED` (terminal, refunds unspent commitments to originator after expiry).
- **Leg States:** `PENDING` → `PARTIALLY_APPROVED` (for M-of-N > 1) → `APPROVED` → `SETTLED` (terminal) | `REVOKED` (terminal) | `EXPIRED` (terminal).
- **Strict Transition Rule:** Impossible transitions (e.g., settling before M-of-N threshold is met, settling a revoked mandate, double-spending a nullifier, cancelling after settlement) **must revert on-chain and return `409 Conflict` in the API**.

### Core Invariants (Must Hold Under Fuzzing & Red-Teaming)
1. **Value Conservation (`INV-1`):** `vault.balanceOf(QUSDC) >= sum(all unspent active deal commitments)` at all times.
2. **Nullifier Uniqueness (`INV-2`):** A `nullifier` can be spent **at most once** across `claimToStealth`, `transferConfidentialNote`, `claimWithZKProof`, and `refundExpiredDeal`.
3. **Scoped Authority & M-of-N Enforcement (`INV-3`):** A leg cannot settle unless `approvalCount >= legThreshold`, `amount <= mandate.maxAmount`, `legBit` is in `mandate.legMask`, `block.timestamp <= mandate.expiresAt`, and `mandate.revoked == false`.
4. **Subtransaction View & Field Redaction Isolation (`INV-4`):** `GET /api/deals/:id/view` and `/receipt` for Party A must **never** return legs where Party A is neither `actor` nor `observer`, nor any fields marked redacted for Party A's role.
5. **Cross-Deal Isolation (`INV-5`):** A commitment, mandate, approval, or nullifier from `dealA` can never affect or drain funds deposited for `dealB`.

---

## 5. Red-Team Threat Model & Test Matrix
1. **Cross-Party Data Leak & Field-Redaction Bypass (IDOR):** Party B requests `GET /api/deals/:id/view` or `/receipt` (JSON or ISO XML) with Party A's `legId`, or tries to read redacted unit-price/margin fields → `403 Forbidden` / fields stripped.
2. **Dual-Factor Auth Bypass:** Missing or invalid API key, expired wallet challenge nonce, or mismatched signer address → `401 Unauthorized`.
3. **Replay, Double-Spend & M-of-N Bypass:** Re-submitting the same EIP-712 signature, same signer voting twice toward M-of-N, or replaying a spent `nullifier` → reverts (`DuplicateSignerApproval` / `NullifierAlreadySpent`).
4. **Authority Escalation & Revocation Race:** Signer claims above `maxAmount`, wrong `legMask`, after `expiresAt`, or after `revokeMandate()` → reverts.
5. **Reentrancy & 6-Decimal Precision:** Reentrant token/receiver callback blocked by CEI + `nonReentrant`; `1e18` vs `1e6` QUSDC mismatch rejected by Fastify JSON schema & tested in Foundry.
6. **Idempotency Collision:** Re-using `Idempotency-Key` with different payload returns `422 Unprocessable Entity`; identical retry returns cached response.

---

## 6. Verification & QIE Ecosystem Integration Checklist
- **Solidity Target:** `0.8.24`, `evm_version = "paris"`, `optimizer = true (200)`.
- **Foundry Suites:** `ConfidentialDealVault.t.sol` (unit + red-team + M-of-N + pluggable `IZKVerifier` mock) & `ConfidentialDealVault.invariant.t.sol` (`INV-1`–`INV-5`).
- **API Suite (`vitest`):** Scoped view + field redaction, dual-factor auth, M-of-N coordination, stealth derivation, idempotency, QIE Pass HMAC signing, QIEDEX quote validation, ISO 20022 XML/JSON export.
- **Testnet Rehearsal (`1983`):** Deploy `MockQUSDC` (6 decimals) + `ConfidentialDealVault` to `https://rpc4testnet.qie.digital/`, verify via Blockscout (`https://testnet.qie.digital/api/`), run 1 full 3-party deal + M-of-N approval + stealth claim + receipt verification.
- **Mainnet Submission (`1990`):** Deploy `ConfidentialDealVault(0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5)` to `https://rpc1mainnet.qie.digital/`, verify on `https://mainnet.qie.digital/api/`, and execute 1 live Mainnet deal.
