# Handoff Record: QIE Testnet (`1983`) Redeploy and Live Flows, 2026-11-28

> **Superseded on 2026-11-28** by [`TESTNET-1983-REDEPLOY-2026-11-28-2.md`](TESTNET-1983-REDEPLOY-2026-11-28-2.md), which is the current deployment. This record covers the first 2026-11-28 deployment (vault `0xF72c9FaFabb8874269040FBb59b69FA685Eca365`), and its contracts stay on chain. The Testnet records from 2026-11-26 (`TESTNET-1983-DEPLOY.md`, `TESTNET-1983-JOINSPLIT.md`, `TESTNET-1983-E2E.md`) are also history.

**Network:** QIE Testnet (`chainId: 1983`, RPC `https://rpc4testnet.qie.digital`, explorer `https://testnet.qie.digital`)
**Deployer:** `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` (keystore `/home/ubuntu/.foundry/keystores/qie-deployer`; the password file is never printed or committed)
**Deploy script:** `contracts/script/DeployQIE.s.sol` (chain guard: chain `1983` uses `MockQUSDC`)
**Compiler:** solc `0.8.24`, `evm_version = "paris"` (no `PUSH0`), optimizer runs `200`

## Deployed Contracts

| Contract | Address |
|---|---|
| `MockQUSDC` (testnet only, 6 decimals) | `0xc20bf12dE2FfcAa6599937051F7e345C6C8f293b` |
| `ConfidentialDealVault` | `0xF72c9FaFabb8874269040FBb59b69FA685Eca365` |
| `DealClaimPlonkVerifier` | `0xbC10F50a43af72c5e3742c104bbD2dbC15c3f5a0` |
| `ZKDealVerifierAdapter` | `0xD5F4257b0be431433a9663e373E46adA2379da69` |
| `JoinSplitPlonkVerifier` | `0xC06C2b507E14748601567160F3512CFDFcb74e5E` |
| `JoinSplitVerifierAdapter` | `0xD0fB4a333aD37E77C555AAe215bf6f5AcB929769` |

Checks at deploy: vault runtime 12,614 bytes, `MAX_LEG_SIGNERS` 16, and the settlement token and verifier adapters read back as the addresses above. Blockscout verification is pending. It was approved on 2026-11-28. Attempts were rejected because the explorer had not indexed the deployment block (`10027510`), so nothing was published. Retry the README command once that block is indexed.

**Superseded (do not use):**
- Redeploy of 2026-11-26 (before per-transfer approvals and PLONK): vault `0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8`, `MockQUSDC` `0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09`.
- First deployment (2026-11-26): vault `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`, `MockQUSDC` `0xc50fEcd59F93458C296103aE69c8Ef88737e2586`.

Data on the superseded contracts does not carry over. Re-verify any payout recorded there against the new vault.

## Live Flows (2026-11-28)

All four flows ran against this deployment and exited `0`.

### 1. Rehearsal: API deal, stealth payout, receipt, dossier (`api/scripts/testnet-rehearsal.ts`)
- Deal `CHARTA-REHEARSAL-1795881598374` created through the API. Leg 0 pays `supplier.qie` 25.00 MockQUSDC.
- Fund (`createAndFundDeal`): `0x497527b032677ca1be9668beccca011961d6e5c905ece1a8ba7f7c06d91dd8f2`
- Mandate grant and claim approval: `0x9a624112ffb2a6cd008c5f6b6fd64c23277f19ce347def253e2a8a6086a750ea`
- Relayed `claimToStealthBySig`: `0xaf8e8d2be6fdf0012aa4acf0375414f38a4eb5dc7b27bf48f4db1e39325e7333`. The stealth address holds 25,000,000 base units.
- Receipt (`camt.054`, 971 bytes) verified. Dossier status `SETTLED`.
- `POST /api/deals/:id/joinsplit` for this API deal returns HTTP 409 (payout-only policy).

### 2. Five-wallet import/export flow (`api/scripts/business-flow-import-export.ts`)
- Deal `IMPORT-PO-1795881754042`: 3 legs (70.00 Factory, 20.00 Freight, 10.00 Margin), 100.00 MockQUSDC.
- One-transaction funding: `0x2344b6fbca9c13a06caa62fc766427bda47cbc7d3c2aa1941a66d3441ee7a5d5`
- Leg 0 2-of-2 approval, completed by `qa.qie`: `0x0c73a9a252b059a7103cb8bec2a902119a97dd2ebb5faccda887be781caf9e9d`
- Leg 0 relayed stealth claim, 70.00 to `supplier.qie`: `0x39fc2242f7870ad6b78bef13902e4b7c9ca57a298f94bdd8bc93e60eec559d4f`
- Leg 1 approval (`acme.qie`): `0x8704ba04c3423de67b5aeb358db18cd7ec398ad9b370f3f21749be6b70a8fe83`
- Leg 1 relayed stealth claim, 20.00 to `freight.qie`: `0x39f42f3486f14a684f538ec3ff73761f3633043cbf529e653cc4431cdee128a2`
- `freight.qie` reading the leg 0 receipt returns HTTP 403. The `auditor.qie` dossier status is `PARTIALLY_SETTLED` because leg 2 is still open.

### 3. Stealth claim and PLONK deal claim (`scripts/testnet-e2e.mjs`)
- Deal `DEAL-T1983-1795882186511`, leg 0 funded: `0x036c6653bcb785291cf9119fcf0be9406729ac20ee2a4d4a65cae85cc8adfb5c`
- Outsider `GET /api/deals/:id/view` returns HTTP 404.
- Relayed `claimToStealthBySig`, 10,000.000000 mQUSDC: `0xa75331b510bdb5c40bdff24fcc94b2acef59c5e84dec0bae3be95a0338037455`
- PLONK `claimWithZKProof` on an on-chain-only deal, 5,000.000000 mQUSDC, nullifier spent: `0xc9bd73b194fc39d63cb82a89cf15c207308608f141ac5c12030597914333013d`
- Scoped ISO 20022 receipt: HTTP 200.

### 4. PLONK JoinSplit (`scripts/testnet-joinsplit-e2e.mjs`)
- On-chain-only deal funded with 10,000.000000 mQUSDC: `0x34808a85afaed72cfedd40909e2d56c25f9c751afb8c77b85f0104388c317ead`
- `transferConfidentialNoteWithZKProof` splits the note into 6,000.000000 and 4,000.000000: `0xda826021fe3280207acc6324ea1b6464b80db749875efdd4f46a4c46e036fb38`
- ERC-20 `Transfer` logs in the JoinSplit transaction: 0.
- The subcontractor decrypts its `EncryptedNoteCreated` note to 6,000.000000. Both output commitments are active, and the input nullifier is spent.

## Notes
- API-created deals take payouts only. Their legs use keccak256 commitments, which the JoinSplit circuit cannot prove, so `/joinsplit` returns HTTP 409 for them. The confidential split runs on-chain against a deal built with Poseidon commitments (`scripts/testnet-joinsplit-e2e.mjs`).
- The business flow settles leg 1 as a stealth payout. An earlier run settled leg 1 with a JoinSplit, which the payout-only policy no longer allows for API-created deals.
- The API applies chain events only once they are `CHAIN_CONFIRMATIONS` (default 12) blocks deep. The rehearsal and business-flow scripts wait for each transaction's block to pass that depth before they read deal state.
- Deployer balance after these runs: 1.596 QIE on `1983`. The deployer holds 0 QIE on `1990`, so the mainnet deployment stays blocked.
