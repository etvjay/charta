> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.

# Handoff Record — Groth16 ZK Circuit (`deal_claim.circom`) & On-Chain `IZKVerifier`

**Timestamp:** 2026-11-26T19:19Z  
**Reviewer Verdict:** `APPROVED` (`qie-redteam-reviewer`)

## 1. Files Created
- [`circuits/deal_claim.circom`](../../circuits/deal_claim.circom) & [`circuits/package.json`](../../circuits/package.json) — 625-constraint Poseidon(5) commitment + Poseidon(2) nullifier + `Num2Bits(64)` range-check circuit matching `ConfidentialDealVault.claimWithZKProof` 6-element `publicInputs`.
- [`contracts/src/verifiers/Groth16DealVerifier.sol`](../../contracts/src/verifiers/Groth16DealVerifier.sol) — `snarkjs` Groth16 verifier (`pragma solidity ^0.8.24`).
- [`contracts/src/verifiers/ZKDealVerifierAdapter.sol`](../../contracts/src/verifiers/ZKDealVerifierAdapter.sol) — `IZKVerifier` adapter enforcing `publicInputs.length == 6` and `< SNARK_SCALAR_FIELD`.
- [`scripts/demo-zk-e2e.mjs`](../../scripts/demo-zk-e2e.mjs) — Live Anvil E2E generating a real `snarkjs` Groth16 proof and executing `ConfidentialDealVault.claimWithZKProof`.

## 2. Evidence Executed
- `forge build && forge inspect Groth16Verifier assembly | grep -i push0 && forge inspect ZKDealVerifierAdapter assembly | grep -i push0` → `NO_PUSH0` on both.
- `node scripts/demo-zk-e2e.mjs` → Exit `0`; real Groth16 proof generated in `551–580 ms`; tampered `amount + 1n` reverted; on-chain `claimWithZKProof` settled `10000.000000 QUSDC` to stealth address with `isNullifierSpent == true`.
