> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.

# Handoff Record — Task 2: Scoped Authority, M-of-N Approvals & Hybrid Confidential Settlement

**Timestamp:** 2026-11-26T17:35Z  
**Reviewer Verdict:** `APPROVED` (`qie-redteam-reviewer`, after 1 red-team fix cycle)

## 1. Files Created / Modified
- [`contracts/src/interfaces/IConfidentialDealVault.sol`](../../contracts/src/interfaces/IConfidentialDealVault.sol) — `AuthorityMandate`, `grantMandate`, `revokeMandate`, `approveLeg`, `claimToStealth`, `transferConfidentialNote`, `setZKVerifier`, `claimWithZKProof`, `refundExpiredDeal`.
- [`contracts/src/ConfidentialDealVault.sol`](../../contracts/src/ConfidentialDealVault.sol) — Full scoped authority, M-of-N approval tracking, nullifier tracking, on-chain note-split commitment hashing, 6-input `IZKVerifier` hook, CEI + `nonReentrant`.
- [`contracts/src/mocks/MockZKVerifier.sol`](../../contracts/src/mocks/MockZKVerifier.sol) — Test-only `IZKVerifier` mock.
- [`contracts/test/ConfidentialDealVault.t.sol`](../../contracts/test/ConfidentialDealVault.t.sol) — 12 unit & red-team tests.

## 2. Red-Team Findings Resolved
- `RT-001` (CRITICAL): `transferConfidentialNote` now computes `outCommitment` on-chain from `(dealId, legIndex, outputRecipients[i], outputAmounts[i], outputSalts[i])` so note values cannot be inflated.
- `RT-002` (WARNING): `claimWithZKProof` binds `legIndex` (`publicInputs[4]`) and `stealthAddress` (`publicInputs[5]`).
- `RT-003` (SUGGESTION): `grantMandate` rejects `maxAmount < previousSpent`.

## 3. Evidence Executed
- `cd /home/ubuntu/qie/contracts && forge test -vv` → Exit `0`; `12 passed; 0 failed; 0 skipped`.
- `forge inspect ConfidentialDealVault assembly | grep -i push0` → 0 matches (`NO_PUSH0`).
