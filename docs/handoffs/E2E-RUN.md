# Handoff Record — Live Local E2E Run (`scripts/demo-e2e.mjs`)

**Timestamp:** 2026-11-26T17:58Z  
**Status:** `E2E RUN COMPLETE: ALL STEPS VERIFIED` (Exit code `0`)

## Command Executed
```bash
cd /home/ubuntu/qie && NODE_PATH=/home/ubuntu/qie/api/node_modules node scripts/demo-e2e.mjs
```

## Observed Output
1. **Anvil (`chainId: 1983`, port `18545`):** Started and deployed `DeployQIE.s.sol` (`--broadcast`):
   - `MockQUSDC`: `0x5fbdb2315678afecb367f032d93f642f64180aa3`
   - `ConfidentialDealVault`: `0xe7f1725e7734ce288f8367e1bb143e90bb3f0512`
2. **Deal Creation & On-Chain Funding:**
   - `POST /api/deals` → HTTP `201`, `dealRoot=0x63c5e054738441a51b6bb9765a0063638181f17779c1a82403291120688d1e9c`
   - `createAndFundDeal` (15,000 MockQUSDC) → Tx `0x2f10ecb1099a3d0f0784a7b9304371f9a0f8880410bbd05e986bf2f3b4ebc78d`
3. **Scoped View & Red-Team Isolation:**
   - Outsider `GET /api/deals/DEAL-LIVE-001/view` → HTTP `403`
   - Supplier `GET /api/deals/DEAL-LIVE-001/view` → HTTP `200`, `visible legs: 1`, `internalMargin: undefined`
4. **Confidential Stealth Claim:**
   - `claimToStealth` → Tx `0xd7b478aa092dc1351c14907f7b049ae7efdbe03bcd735a040712f7209f91ed9c`
   - Stealth Address `0xd3F67ecD29E04466Fc55c56f9d5795beD61bC286` balance: `10000000000` (`10000.000000 QUSDC`)
   - `isNullifierSpent`: `true`
5. **Scoped Receipts:**
   - JSON Receipt → HTTP `200` (`amountQusdc=10000.000000`, `ISO=camt.054.001.08`)
   - XML Receipt → HTTP `200` (`927` bytes, `<BkToCstmrDbtCdtNtfctn>` verified)
