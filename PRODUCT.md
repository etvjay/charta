# PRODUCT.md — Charta (Confidential Multiparty Deal Settlement on QIE)

## 1. Product Identity & Hackathon Alignment
- **Name:** **Charta**
- **Title:** Charta — Confidential Multiparty Deal Settlement on QIE
- **Subtitle:** Confidential multiparty deal sheets on one shared transaction.
- **Tagline:** Coordinate multi-party B2B deals on one shared transaction. Scoped API views keep margins, pricing, and unrelated terms away from counterparties who should not see them. Chain observers are not covered by scoped views (see section 2a).
- **Primary Track:** **Commerce & Real World** (QIE Hackathon 3.0 · Mainnet Edition)
- **Secondary Track:** **DeFi & Financial Infrastructure**
- **Target Network:** QIE Mainnet (`chainId: 1990`) using **QUSDC** (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, 6 decimals), rehearsed on QIE Testnet (`chainId: 1983`) with a clearly labeled 6-decimal `MockQUSDC`.
- **Tech Stack:** Foundry (`solc 0.8.24`, `evm_version = "paris"`, optimizer `200`) + Fastify / TypeScript + SQLite (`node:sqlite`) or PostgreSQL (`DATABASE_URL`) + Vite React TypeScript UI.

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
3. **Scoped Authority (Bitmask, Cap, Expiry, Per-Transfer Approvals, Instant Revocation):**
   - Every mandate binds `(dealId, actor, legMask, maxAmount, expiresAt, revoked)`.
   - **Per-transfer approvals:** Each leg has an approval threshold (e.g., `2-of-3`: Buyer Finance + QA + Freight). An approver calls `approveTransfer(dealId, legIndex, transferDigest)` for one exact transfer. The digest comes from `joinSplitApprovalDigest` or `claimApprovalDigest`. A signer approves a digest once, and distinct signers per leg are capped at 16 across all of the leg's transfers.
   - **Instant on-chain revocation:** Originator can call `revokeMandate` on-chain at any time before settlement. Revoking a mandate invalidates that signer's earlier approvals, and so does re-granting it after a revoke or expiry. Re-granting an active mandate leaves earlier approvals in place. A revoked or expired signer no longer counts for the leg, so a new signer can take its slot. A leg full of live signers rejects a new signer.
4. **Privacy / Confidential Transfers (Hybrid Stealth + Commitment Pool + Pluggable `IZKVerifier`):**
   - **Shielded Note Commitments & Nullifiers:** Each leg is funded as an opaque note commitment `C_i = keccak256(abi.encode(dealId, legId, stealthAddress, amount, salt))` inside `ConfidentialDealVault`. Chain observers see the aggregate deal funding, the opaque commitments, and the claim payouts (see section 2a). Per-leg terms are stored off chain by the API, and scoped views limit who can read them.
   - **Stealth Address Settlement (ERC-5564-style ECDH):** Payouts settle to fresh one-time `stealthAddress` accounts derived from the recipient's viewing/spending pubkeys + an ephemeral pubkey in an encrypted note envelope, breaking on-chain linkability to the recipient's public `.qie` address.
   - **Confidential Note Split:** A note is split only through `transferConfidentialNoteWithZKProof`, a 1-in-2-out JoinSplit with a PLONK proof. It consumes one nullifier and creates two encrypted output notes, with no external ERC-20 `Transfer` log. Amounts and output recipients are hidden from chain observers.
   - **Immutable PLONK Verifiers:** `ConfidentialDealVault` takes its `IZKVerifier` addresses as constructor arguments. Proofs are PLONK, generated with snarkjs. The vault has no setter functions, so a verifier cannot be swapped after deployment.
   - **Honesty Boundary:** Claim payouts are public. The amount and the one-time stealth destination appear in the ERC-20 `Transfer` log and in `ConfidentialReceiptAnchored`. Only the JoinSplit hides amounts and output recipients from chain observers. Scoped views limit what the API returns to each caller. They are access control, not cryptography.
5. **Business API & Receipts:**
   - Fastify REST API with JSON Schema validation, `Idempotency-Key` enforcement, explicit state machine, and append-only audit records.
   - Per-party **Verifiable Receipts** containing Merkle inclusion proof + on-chain txHash/commitment/nullifier + **ISO 20022 `pain.001` / `camt.054` XML & JSON** export (strictly scoped to the caller's authorized legs).

---

## 2a. What is public

**Public on chain:**
- Deal existence and `dealId`, the originator, expiry, and funded total (`DealFunded`).
- Leg count, approval thresholds, `dealRoot`, and leg commitments (hashes).
- Mandates: grantee address, leg bitmask, cap, and expiry (`MandateGranted`). Revocations (`MandateRevoked`).
- Approvals: approver address, transfer digest, and approval count (`TransferApproved`).
- Spent nullifiers (`NoteSpent`) and refunds (`DealRefunded`, with the amount).
- Claim payouts: the amount and the stealth destination appear in the ERC-20 `Transfer`. `ConfidentialReceiptAnchored` carries the amount and nullifier.
- Encrypted output notes of a JoinSplit (`EncryptedNoteCreated`). Only their recipients can read them.

**Hidden from chain observers:**
- Amounts and output recipients of JoinSplit transfers.
- An approver sees only a transfer digest. An approver who must check amounts needs the openings from the party that built the transfer, shared off chain.

**Off chain (API operator):**
- The API operator (whoever runs the API server: the Charta project for the hosted API, you if you self-host) stores the deal records needed for scoped views and receipts, and it can read the fields it stores. Stored in plaintext: the deal's total amount; for each leg, the title, amount, terms (key/value pairs), actor, observer, and approver addresses, actor QIE ID, actor spending public key, redaction lists, and the stealth envelope (stealth address, ephemeral public key, salt, commitment, nullifier). An `encryptedTermsBlob` is stored as sent.
- Scoped views remove term keys by role: `redactedFieldsForActor` applies to the actor, and `redactedFieldsForObserver` applies to observers and approvers. The originator sees every term. Each leg's amount is returned to every role that can see the leg. The stealth envelope goes only to the actor.
- Scoped views limit what each authenticated caller sees. They are access control, not cryptography. Chain observers are not covered by scoped views.

## 3. System Boundaries & Architecture

| Layer | Responsibility | Authoritative State |
|---|---|---|
| **Smart Contract (`ConfidentialDealVault.sol`)** | Holds QUSDC escrow/shielded pool; anchors `dealRoot` & note commitments; enforces `AuthorityMandate`, per-transfer approvals (`approveTransfer`), and `revokeMandate`; tracks `nullifiers`; executes `claimToStealth`, `claimToStealthBySig`, `transferConfidentialNoteWithZKProof`, and `claimWithZKProof` (both proof paths use immutable PLONK verifiers); emits `DealFunded`, `MandateRevoked`, `TransferApproved`, `NoteSpent`, `ConfidentialReceiptAnchored`. | **Authoritative** for custody, mandates, per-transfer approvals, commitments, nullifiers, and settlement finality. |
| **Business API (`api/` — Fastify + SQLite or PostgreSQL)** | Dual-factor auth (API Key + EIP-191/712 wallet signature); SQLite or PostgreSQL persistence (`DATABASE_URL` selects PostgreSQL); **scoped subtransaction views + field-level redaction**; ECDH stealth envelopes & Merkle proofs; idempotency keys; verifiable JSON receipts + ISO 20022 `pain.001`/`camt.054` XML & JSON export; optional QIE Pass HMAC adapter & QIEDEX Mainnet swap helper. | **Authoritative** for off-chain commercial terms, redaction rules & scoped projections; **derived/cached** for on-chain status (reconciled via RPC). |
| **Demo UI (`ui/` — Vite + React + TS)** | Connects QIE Wallet (EIP-6963 `me.qiewallet` / `window.qie`); serves the Charta marketing site and a docs shell with the judge-ready core pages (concepts, what is public, quickstart, API, SDK, MCP). The landing page has a role picker that previews what the Originator, Supplier, and Auditor each see, using labeled illustrative data. The `/app` pages (connect, open deal, new deal, deal, leg) load a deal from a Charta API and shows the scoped view for the connected wallet, with each request signed by the wallet. From the wallet it creates and funds a deal, grants leg mandates, approves transfer digests, claims payouts (relayed by the API), and reads receipts. Funding and approvals are vault transactions sent by the user wallet. | Holds no private keys. The pasted API key lives in page memory only. Every transaction is confirmed in the wallet. |

---

## 4. State Machine & Security Invariants

### Deal & Leg Lifecycle
- **Deal States:** `DRAFT` → `FUNDED` → `PARTIALLY_SETTLED` → `SETTLED` (terminal) | `CANCELLED` (terminal, refunds unspent commitments to originator after expiry).
- **Transfer States:** The chain has no leg state enum. A transfer digest has an approval count (`getTransferApprovalCount`), and the transfer executes once the count reaches the leg threshold. Mandates are live, revoked (`MandateRevoked`), or expired (`expiresAt`).
- **Strict Transition Rule:** Impossible transitions (e.g., executing a transfer before its approval threshold is met, settling a revoked mandate, double-spending a nullifier, cancelling after settlement) **must revert on-chain and return `409 Conflict` in the API**.

### Core Invariants (Must Hold Under Fuzzing & Red-Teaming)
1. **Value Conservation (`INV-1`):** `vault.balanceOf(QUSDC) >= sum(all unspent active deal commitments)` at all times.
2. **Nullifier Uniqueness (`INV-2`):** A `nullifier` can be spent **at most once** across `claimToStealth`, `claimToStealthBySig`, `claimWithZKProof`, `transferConfidentialNoteWithZKProof`, and `refundExpiredDeal`.
3. **Scoped Authority & Approval Enforcement (`INV-3`):** A transfer cannot execute unless its approval count for that exact digest (`getTransferApprovalCount`) is at least the leg threshold (`getLegThreshold`), `legBit` is in `mandate.legMask`, `block.timestamp <= mandate.expiresAt`, and `mandate.revoked == false`. For claims, `amount <= mandate.maxAmount` also holds. JoinSplit amounts are private, so the vault does not apply `maxAmount` to JoinSplit spends.
4. **Subtransaction View & Field Redaction Isolation (`INV-4`):** `GET /api/deals/:id/view` and `/receipt` for Party A must **never** return legs where Party A is neither `actor` nor `observer`, nor any fields marked redacted for Party A's role.
5. **Cross-Deal Isolation (`INV-5`):** A commitment, mandate, approval, or nullifier from `dealA` can never affect or drain funds deposited for `dealB`.

---

## 5. Red-Team Threat Model & Test Matrix
1. **Cross-Party Data Leak & Field-Redaction Bypass (IDOR):** Party B requests `GET /api/deals/:id/view` or `/receipt` (JSON or ISO XML) with Party A's `legId`, or tries to read redacted unit-price/margin fields → `403 Forbidden` / fields stripped.
2. **Dual-Factor Auth Bypass:** Missing or invalid API key, expired wallet challenge nonce, or mismatched signer address → `401 Unauthorized`.
3. **Replay, Double-Spend & Approval Bypass:** Re-submitting the same EIP-712 signature, same signer approving the same transfer digest twice, or replaying a spent `nullifier` → reverts (`DuplicateSignerApproval` / `NullifierAlreadySpent`).
4. **Authority Escalation & Revocation Race:** Signer claims above `maxAmount`, wrong `legMask`, after `expiresAt`, or after `revokeMandate()` → reverts.
5. **Reentrancy & 6-Decimal Precision:** Reentrant token/receiver callback blocked by CEI + `nonReentrant`; `1e18` vs `1e6` QUSDC mismatch rejected by Fastify JSON schema & tested in Foundry.
6. **Idempotency Collision:** Re-using `Idempotency-Key` with different payload returns `422 Unprocessable Entity`; identical retry returns cached response.

---

## 6. Verification & QIE Ecosystem Integration Checklist
- **Solidity Target:** `0.8.24`, `evm_version = "paris"`, `optimizer = true (200)`.
- **Foundry Suites:** `ConfidentialDealVault.t.sol` (unit + red-team + per-transfer approvals + `IZKVerifier` mock) & `ConfidentialDealVault.invariant.t.sol` (value conservation, nullifier never double-spent, and revoked mandate never settles; these cover `INV-1`, `INV-2`, and part of `INV-3`).
- **Additional Foundry Suites:** `ApprovalBinding.t.sol`, `PlonkVerifiers.t.sol`, `Hardening.t.sol`, `RedTeamFixes.t.sol`. Last full run: `forge test` 73/73 (70 unit, 3 invariant).
- **API Suite (`vitest`):** Scoped view + field redaction, dual-factor auth, approval coordination, stealth derivation, idempotency, QIE Pass HMAC signing, QIEDEX quote validation, ISO 20022 XML/JSON export.
- **Testnet Rehearsal (`1983`):** Deploy `MockQUSDC` (6 decimals) + `ConfidentialDealVault` to `https://rpc4testnet.qie.digital/`, verify via Blockscout (`https://testnet.qie.digital/api/`), run 1 full 3-party deal + per-transfer approval + stealth claim + receipt verification. Done on 2026-11-28 for the current deployment (see `docs/handoffs/TESTNET-1983-REDEPLOY-2026-11-28-2.md`): the rehearsal, business flow, stealth and ZK claim, and JoinSplit scripts all pass live. Blockscout verification of that deployment is pending. It was approved on 2026-11-28, but the explorer does not yet index its creation blocks (`10029418`, `10029419`), so nothing is published.
- **Mainnet Submission (`1990`):** Deployed and verified on Blockscout on 2026-11-28 with the official QUSDC (vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`; see `docs/handoffs/MAINNET-1990-DEPLOY-2026-11-28.md`). Live mainnet deals ran on 2026-11-29 and 2026-11-30 (see `docs/handoffs/MAINNET-1990-E2E-2026-11-29.md` and `docs/handoffs/MAINNET-1990-QA-2026-11-30.md`).
