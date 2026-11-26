# Handoff Record — Task 7: QIE Testnet (1983) & Mainnet (1990) Deployment Prep & Live Fork Verification

**Timestamp:** 2026-11-26T17:50Z  
**Status:** Live fork simulations PASSED on both `1990` and `1983`; awaiting funded deployer key for `--broadcast` + Blockscout verification.

## 1. Files Created
- [`contracts/script/DeployQIE.s.sol`](../../contracts/script/DeployQIE.s.sol) — Uses `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` on `block.chainid == 1990`, deploys `MockQUSDC` on `1983`/local.
- [`.env.example`](../../.env.example), [`README.md`](../../README.md).

## 2. Evidence Executed
- `forge script script/DeployQIE.s.sol:DeployQIE --fork-url https://rpc1mainnet.qie.digital` → Exit `0`; `Chain ID: 1990`, `tokenAddr: 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, est. gas `2,673,136` at `2.000000001 gwei` (`0.005346272 QIE`).
- `forge script script/DeployQIE.s.sol:DeployQIE --fork-url https://rpc4testnet.qie.digital` → Exit `0`; `Chain ID: 1983`, est. gas `3,220,462` at `0.000000015 gwei`.

## 3. Next Blocker for Live Broadcast
- Import/fund a QIE deployer key (`cast wallet import qie-deployer --interactive`), then run the `forge script --broadcast` and `forge verify-contract --verifier blockscout` commands in [`README.md`](../../README.md) on Testnet (`1983`) and Mainnet (`1990`).
