> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.
> The current deployment is in [`TESTNET-1983-REDEPLOY-2026-11-28.md`](TESTNET-1983-REDEPLOY-2026-11-28.md). This record describes the superseded deployment.

# Handoff Record — Live QIE Testnet (`1983`) Upgraded Vault + ZK JoinSplit & Encrypted Transfer

**Timestamp:** 2026-11-26T19:45Z  
**Network:** QIE Testnet (`chainId: 1983`, RPC `https://rpc4testnet.qie.digital`)

## Deployed Contracts (Testnet `1983`)
- `MockQUSDC` (Testnet Only, 6 dec): `0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09`
- `ConfidentialDealVault`: [`0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8`](https://testnet.qie.digital/address/0x7d98b5ac2c8e7afee66a73034f64a2eb85eefcd8) (`Pass - Verified` on Blockscout)
- `Groth16Verifier`: `0x3c2136cD3c1d5F172b299B5c18B247909df2Bc41`
- `ZKDealVerifierAdapter`: `0xf3537320811B49B16e46B3380bFDA410D13F2B7D`
- `JoinSplitGroth16Verifier`: `0x3257549de4648E15BeDdF9760520ED72279dF47C`
- `JoinSplitVerifierAdapter`: `0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00`

## Live Testnet (`1983`) JoinSplit + AES-256-GCM Encrypted Transfer Evidence
- **Command:** `cd /home/ubuntu/qie && node scripts/testnet-joinsplit-e2e.mjs` (Exit `0`)
- **Funded Deal Tx:** [`0xba06f8d7f9cc2663df7d2cbadb1b05454ae841865c0b47252508515893f41ad5`](https://testnet.qie.digital/tx/0xba06f8d7f9cc2663df7d2cbadb1b05454ae841865c0b47252508515893f41ad5)
- **Live JoinSplit Tx:** [`0x278c9bd59069acd6c35e18811a76c8adcba99058db3a8195dbffc3108091d1bb`](https://testnet.qie.digital/tx/0x278c9bd59069acd6c35e18811a76c8adcba99058db3a8195dbffc3108091d1bb)
- **ERC-20 `Transfer` logs in JoinSplit tx:** `0`
- **Subcontractor decrypted `EncryptedNoteCreated`:** `amount=6000000000` (`6000.000000 mQUSDC`)
- **On-Chain State:** `out0=true`, `out1=true`, `nullifierSpent=true`
