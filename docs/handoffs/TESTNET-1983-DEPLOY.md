> **Superseded** on 2026-11-28: approvals are per transfer, the non-ZK split was removed, and the proofs are PLONK. Kept as a historical record.
> The current deployment is in [`TESTNET-1983-REDEPLOY-2026-11-28.md`](TESTNET-1983-REDEPLOY-2026-11-28.md). This record describes the superseded deployment.

# Handoff Record — QIE Testnet (`1983`) Live Deployment & Blockscout Verification

**Timestamp:** 2026-11-26T19:29Z  
**Network:** QIE Testnet (`chainId: 1983`, RPC `https://rpc4testnet.qie.digital`)  
**Deployer:** `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` (`qie-deployer`)

## Deployed & Blockscout-Verified Contracts
| Contract | Address | Explorer | Status |
|---|---|---|---|
| `MockQUSDC` (Testnet Only, 6 dec) | `0xc50fEcd59F93458C296103aE69c8Ef88737e2586` | https://testnet.qie.digital/address/0xc50fecd59f93458c296103ae69c8ef88737e2586 | `Pass - Verified` |
| `ConfidentialDealVault` | `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097` | https://testnet.qie.digital/address/0xcf3b8e9b837d4ddb49ebc0f5afd2597f0a4f5097 | `Pass - Verified` |
| `Groth16Verifier` | `0x9DD950E5982E8baa0A09A212135C99eb6225e24D` | https://testnet.qie.digital/address/0x9dd950e5982e8baa0a09a212135c99eb6225e24d | `Pass - Verified` |
| `ZKDealVerifierAdapter` | `0x0DF2bb94d8F079514c37a736D1b7AbE75D3Fc03C` | https://testnet.qie.digital/address/0x0df2bb94d8f079514c37a736d1b7abe75d3fc03c | `Pass - Verified` |

## Next Step
Fund `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` with **~0.02 QIE** on **QIE Mainnet (`1990`)** and run `DeployQIE.s.sol` + Blockscout verification against `https://rpc1mainnet.qie.digital`.
