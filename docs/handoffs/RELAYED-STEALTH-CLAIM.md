# Handoff Record — Relayed EIP-712 Stealth Claim (`claimToStealthBySig`)

**Timestamp:** 2026-11-26T18:04Z  
**Reviewer Verdict:** `APPROVED` (`qie-redteam-reviewer`)

## 1. Files Modified
- [`contracts/src/interfaces/IConfidentialDealVault.sol`](../../contracts/src/interfaces/IConfidentialDealVault.sol) — `InvalidSignature`, `SignatureExpired`, `claimToStealthBySig`.
- [`contracts/src/ConfidentialDealVault.sol`](../../contracts/src/ConfidentialDealVault.sol) — Dynamic EIP-712 `DOMAIN_SEPARATOR()`, `CLAIM_TYPEHASH`, `_recoverSigner` (strict `length == 65`, `s <= SECP256K1_HALF_N`, `v in {27, 28}`), shared `_executeStealthClaim` + `_consumeNoteAndMandate(..., actor)`.
- [`contracts/test/ConfidentialDealVault.t.sol`](../../contracts/test/ConfidentialDealVault.t.sol) — `test_ClaimToStealthBySig_RelayerSubmitsWithoutLinkingActorMsgSender` & `test_ClaimToStealthBySig_RevertsOnExpiredDeadlineOrWrongSigner`.
- [`scripts/demo-e2e.mjs`](../../scripts/demo-e2e.mjs) — Updated Step 7 to sign EIP-712 `ClaimToStealth` off-chain as Supplier and broadcast via neutral relayer (`outWallet`).

## 2. Evidence Executed
- `cd /home/ubuntu/qie/contracts && forge test --match-path test/ConfidentialDealVault.t.sol -vv` → **14 passed; 0 failed; 0 skipped**.
- `forge test --match-path test/ConfidentialDealVault.invariant.t.sol -vv` → **3 passed; 0 failed** (`256` runs, `128,000` calls each).
- `forge inspect ConfidentialDealVault assembly | grep -i push0` → `NO_PUSH0_FOUND`.
- `NODE_PATH=/home/ubuntu/qie/api/node_modules node scripts/demo-e2e.mjs` → `E2E RUN COMPLETE: ALL STEPS VERIFIED` (Relayed Claim Tx `0x193611f4933cb7621cebadaa3b89a89371ecc695350e8fd014fbc791acd074d6`, `msg.sender=0x90F79bf6EB2c4f870365E785982E1f101E93b906`, Stealth Address `0xA22C20035bc63A91303E6bA6e76705b39A701945` balance `10000000000`, `Nullifier Spent: true`).
