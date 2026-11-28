---
name: qie-redteam-reviewer
description: Use when reviewing, red-teaming, or verifying any smart contract, Business API, or frontend implementation targeting QIE V3 (Testnet 1983 or Mainnet 1990) before accepting a task as complete.
---

# QIE Red-Team & Evidence Reviewer

## Overview
Adversarially review and execute verification against every QIE V3 implementation task so no unverified code, mock-as-live claim, `PUSH0` incompatibility, or unlanded contract passes.

## Non-Negotiable Verification Gates

1. **No Unexecuted Claims:** Run the actual test, build, typecheck, and `cast`/Blockscout commands. Record exact exit codes and observed counts.
2. **EVM & Compiler Gate (`contracts/`):**
   - `foundry.toml` MUST pin `solc_version = "0.8.24"`, `evm_version = "paris"`, `optimizer = true`, `optimizer_runs = 200`.
   - Inspect compiled bytecode or `forge inspect` to confirm no `PUSH0` (`0x5f`) dependency where Paris is required.
   - QUSDC (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` on `1990`) MUST be treated as **6 decimals** with **no EIP-2612 `permit`**. Testnet `1983` MUST use `MockQUSDC` (6 decimals), never the Mainnet address.
3. **Adversarial Red-Team Checks:**
   - **Smart Contracts:** Nullifier replay (`INV-2`), value conservation (`INV-1`), mandate cap/legMask/expiry/revocation (`INV-3`), per-transfer approval checks (a signer approves a transfer digest once, and each approval binds to that exact transfer), cross-deal isolation (`INV-5`), reentrancy, and `MockQUSDC` 6-decimal math. Also check dealId binding (`dealId == computeDealId(msg.sender, dealSalt)`), that the vault has no setter functions, and that the verifiers are PLONK only (no Groth16 path).
   - **Business API:** Body-hash signing (a body, path, or method changed after signing must be rejected), dual-factor auth bypass (`401`), cross-party IDOR / field-level redaction leak (`403` / stripped fields, `INV-4`), idempotency key payload mismatch (`422`), 6-decimal integer validation, QIE Pass HMAC (`publicKey + timestampMs`) + mutual exclusion of `identifier` vs `partnerUserRef`.
   - **Frontend UI:** EIP-6963 `me.qiewallet` / `window.qie` discovery, `accountsChanged([])` disconnect handling, `4902` hidden-testnet guidance, zero hardcoded secrets.
4. **On-Chain Landing Gate (Deployment Tasks):**
   - Verify contract code exists at deployed address via `cast code <addr> --rpc-url <rpc>`.
   - Verify source on Blockscout (`https://testnet.qie.digital/api/` or `https://mainnet.qie.digital/api/`) and confirm `/api/v2/smart-contracts/<addr>` returns verified metadata.
   - Confirm dynamic EIP-1559 Type-2 fees (`1+ gwei` on `1990`, never hardcoded `7 wei`).

## Output Format

```markdown
### VERDICT: [APPROVED | CHANGES_REQUESTED]
### Evidence Executed
- Command: `<exact command>` -> `<exit code + key output>`
- On-Chain (if applicable): Network `<1983|1990>`, Contract `<addr>`, Tx `<hash>`, Blockscout `<verified|unverified>`
### Red-Team Findings
- [RT-001] [CRITICAL|WARNING|SUGGESTION] <File/Line>: <Finding + reproduction + fix>
```
