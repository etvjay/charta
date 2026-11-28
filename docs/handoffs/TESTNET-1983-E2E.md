> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.
> The current deployment is in [`TESTNET-1983-REDEPLOY-2026-11-28.md`](TESTNET-1983-REDEPLOY-2026-11-28.md). This record describes the superseded deployment.

# Handoff Record — Live QIE Testnet (`1983`) E2E Execution

**Timestamp:** 2026-11-26T19:33Z  
**Network:** QIE Testnet (`chainId: 1983`, RPC `https://rpc4testnet.qie.digital`)  
**Status:** `LIVE QIE TESTNET (1983) E2E COMPLETE!` (Exit code `0`)

## Command Executed
```bash
cd /home/ubuntu/qie && node scripts/testnet-e2e.mjs
```

## Live Testnet (`1983`) Transaction Evidence
- **Vault:** [`0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`](https://testnet.qie.digital/address/0xcf3b8e9b837d4ddb49ebc0f5afd2597f0a4f5097)
- **MockQUSDC:** [`0xc50fEcd59F93458C296103aE69c8Ef88737e2586`](https://testnet.qie.digital/address/0xc50fecd59f93458c296103ae69c8ef88737e2586)
- **API Deal Created:** `DEAL-T1983-1795721518005` (`HTTP 201`, `dealRoot=0xcc44104f80bd6031156b5bd0cd8b2a9c15eab4899cfd3d2f1e4652a13c76fb1e`)
- **Stealth Deal Funded Tx:** [`0x570f9a104ef946912c5ab429521fcfdd2698b5763fe0921effe7d0fde662047f`](https://testnet.qie.digital/tx/0x570f9a104ef946912c5ab429521fcfdd2698b5763fe0921effe7d0fde662047f)
- **Outsider `GET /view`:** `HTTP 403`
- **Relayed EIP-712 Stealth Claim Tx (`claimToStealthBySig`):** [`0xe97f96e389b023240945037228b53c6cffb2b5a124ecc798910a0481d84843de`](https://testnet.qie.digital/tx/0xe97f96e389b023240945037228b53c6cffb2b5a124ecc798910a0481d84843de) → `10000000000` (`10,000.000000 mQUSDC`) at `0x8bD9414803A51d388797e1Daa321b439C9A993FB`
- **Groth16 ZK Claim Tx (`claimWithZKProof`):** [`0x3feb10e65ca5cc5e6fb6302ddeb6a3ff36e7effbbb0c966166a615c83c2e6bc7`](https://testnet.qie.digital/tx/0x3feb10e65ca5cc5e6fb6302ddeb6a3ff36e7effbbb0c966166a615c83c2e6bc7) → `5000000000` (`5,000.000000 mQUSDC`) at `0x9dC36Ff505dECe31dffd9009340C061B67E09218`, `Nullifier Spent: true`
- **Scoped ISO 20022 XML Receipt:** `HTTP 200`
