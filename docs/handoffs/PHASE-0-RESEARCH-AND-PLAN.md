# Handoff Record — Phase 0: QIE Environment Research, Spec & Superpowers Plan

**Timestamp:** 2026-11-26T14:34Z  
**Status:** Complete (No application code written yet)

## 1. What Was Done
1. **QIE Hackathon 3.0 & Ecosystem Discovery (`parallel-cli`):**
   - Verified deadline **23:59 CET, Nov 30, 2026**, Mainnet-only deployment (`1990`), $17K prize pool, 50/50 milestone payout, and 5 tracks (targeting **Commerce & Real World** + **DeFi & Financial Infrastructure**).
2. **Parallel `ultra` Deep Research (`trun_1cf82a09d4234e289863ea49f31d8481`):**
   - Saved full report to [`docs/research/qie-environment.md`](../research/qie-environment.md) and [`docs/research/qie-environment.json`](../research/qie-environment.json).
3. **Live QIE Environment Verification (`cast` & `curl`):**
   - **QIE Mainnet (`1990`):** `https://rpc1mainnet.qie.digital/` live (block `12186597`, `base_fee = 1000000000` wei / `1 gwei`), Blockscout v2 API live at `https://mainnet.qie.digital/api/v2/stats`.
   - **QIE Testnet (`1983`):** `https://rpc1testnet.qie.digital/` timed out; verified fallback `https://rpc4testnet.qie.digital/` live (block `9985514`, `base_fee = 7` wei), Blockscout v2 API live at `https://testnet.qie.digital/api/v2/stats`.
4. **Created Core Documents:**
   - [`SKILL.md`](../../SKILL.md) — QIE V3 Builder Environment Skill (`solc 0.8.24`, `paris`, 6-decimal QUSDC, no `permit`, EIP-6963 `me.qiewallet`, `4902` testnet toggle quirk).
   - [`PRODUCT.md`](../../PRODUCT.md) — Full product spec (Hybrid Stealth + Commitment/Nullifier Pool + pluggable `IZKVerifier`, scoped subtransaction views + field redaction, M-of-N scoped authority + instant revocation, Fastify + SQLite Business API, dual-factor auth, QIEDEX swap helper, optional QIE Pass adapter, JSON + ISO 20022 XML/JSON receipts, `INV-1`–`INV-5`, red-team matrix).
   - [`docs/superpowers/plans/2026-11-26-scoped-deal-sheet-api.md`](../superpowers/plans/2026-11-26-scoped-deal-sheet-api.md) — Superpowers 7-task TDD + invariant + red-team + deployment plan.

## 2. Workspace State
- `contracts/` — Foundry initialized (`forge-std` installed; no custom contracts written yet).
- `api/` — `package.json` & `tsconfig.json` initialized (`npm install` ran earlier for Express; Task 4 will update dependencies to `fastify` + `better-sqlite3`).
- `ui/` — Empty directory ready for Task 6.

## 3. Handoff to Task 1
- **Next Action:** Await user confirmation of **Native** vs **Subagent-driven** execution, then execute **Task 1** (`ConfidentialDealVault` core + `IZKVerifier` + `MockQUSDC` + unit tests) and record `docs/handoffs/TASK-1.md`.
