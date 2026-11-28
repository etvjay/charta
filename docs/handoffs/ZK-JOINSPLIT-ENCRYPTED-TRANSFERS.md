> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.

# Handoff Record — ZK JoinSplit (`joinsplit.circom`) & AES-256-GCM Encrypted Transfers

**Timestamp:** 2026-11-26T19:40Z  
**Reviewer Verdict:** `APPROVED` (`qie-redteam-reviewer`)

## 1. Files Created / Modified
- [`circuits/joinsplit.circom`](../../circuits/joinsplit.circom) — 1-in / 2-out JoinSplit circuit (`1,395` constraints, `Num2Bits(64)` range checks, `outAmount0 + outAmount1 === inAmount`, zero amounts/addresses in public inputs).
- [`contracts/src/verifiers/JoinSplitVerifier.sol`](../../contracts/src/verifiers/JoinSplitVerifier.sol) & [`contracts/src/verifiers/JoinSplitVerifierAdapter.sol`](../../contracts/src/verifiers/JoinSplitVerifierAdapter.sol) — `NO_PUSH0` Groth16 verifier + 6-signal `IZKVerifier` adapter.
- [`contracts/src/ConfidentialDealVault.sol`](../../contracts/src/ConfidentialDealVault.sol) & [`contracts/src/interfaces/IConfidentialDealVault.sol`](../../contracts/src/interfaces/IConfidentialDealVault.sol) — `setJoinSplitVerifier`, `transferConfidentialNoteWithZKProof`, `EncryptedNoteCreated`.
- [`api/src/crypto/noteEncryption.ts`](../../api/src/crypto/noteEncryption.ts) & [`api/test/noteEncryption.test.ts`](../../api/test/noteEncryption.test.ts) — Ephemeral secp256k1 ECDH + HKDF-SHA256 + AES-256-GCM encrypted note envelopes.
- [`scripts/demo-joinsplit-e2e.mjs`](../../scripts/demo-joinsplit-e2e.mjs) — Live Anvil E2E proving `10,000 -> 6,000 + 4,000`, emitting `EncryptedNoteCreated` with zero ERC-20 `Transfer` logs, and decrypting as subcontractor.

## 2. Evidence Executed
- `cd /home/ubuntu/qie/contracts && forge test --match-path test/ConfidentialDealVault.t.sol -vv` → **14 passed, 0 failed**.
- `cd /home/ubuntu/qie/api && npm test && npm run typecheck && npm run build` → **10 passed (10)** across 3 test files.
- `cd /home/ubuntu/qie && node scripts/demo-joinsplit-e2e.mjs` → Exit `0` (`729–774 ms` Groth16 proof, `0` ERC-20 `Transfer` logs, `6000000000` decrypted from on-chain event).
