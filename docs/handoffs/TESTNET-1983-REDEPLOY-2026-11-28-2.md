# Handoff Record: QIE Testnet (`1983`) Second Redeploy and Live Flows, 2026-11-28

> **Current deployment.** This record replaces [`TESTNET-1983-REDEPLOY-2026-11-28.md`](TESTNET-1983-REDEPLOY-2026-11-28.md), the first 2026-11-28 deployment, which is now superseded. Blockscout verification is **pending**: the explorer does not yet index this deployment's creation blocks, so no source is published.

- **Network:** QIE Testnet (`chainId: 1983`, RPC `https://rpc4testnet.qie.digital`, explorer `https://testnet.qie.digital`)
- **Deployer:** `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` (keystore `/home/ubuntu/.foundry/keystores/qie-deployer`; the password file is never printed or committed)
- **Deploy script:** `contracts/script/DeployQIE.s.sol` (chain guard: chain `1983` uses `MockQUSDC`)
- **Compiler:** solc `0.8.24`, `evm_version = "paris"` (no `PUSH0`), optimizer runs `200`
- **Command (from `contracts/`):** `forge script script/DeployQIE.s.sol:DeployQIE --rpc-url https://rpc4testnet.qie.digital --account qie-deployer --password-file <password file> --broadcast`
- **Previous broadcast:** backed up to `/home/ubuntu/broadcast-backups/1983-before-redeploy-20261128T175431Z` (the first 2026-11-28 deployment).

## Deployed Contracts

| Contract | Address | Creation tx | Block |
|---|---|---|---|
| `MockQUSDC` (testnet only, 6 decimals) | `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e` | `0xca2550c614bc7d49bed11e15d57482256536e8992e1a1e3de8e198d791924223` | 10029418 |
| `ConfidentialDealVault` | `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b` | `0x6b445ed2dead7d7f2d8775aebe4e5e19bef0a91a6bf603298a52a9d0070a11ae` | 10029419 |
| `DealClaimPlonkVerifier` | `0xce76b666A5D823C4AA317fbe389Ed0959D585452` | `0x1b1b34216351d0db2500bfd396b6647611166b8a7e1ea1d3d5c0beefabb53537` | 10029419 |
| `ZKDealVerifierAdapter` | `0x1626Bf99Be5163864fFEB002ef856E0b7b39b9F6` | `0x6e599735874b69f3cbe9b8f9efe4ed42657fb89e79266a6693562fe12cf44c19` | 10029419 |
| `JoinSplitPlonkVerifier` | `0x1e7e99e8c1baf6B3c826d2fCA9e7b0dAd09e31a7` | `0xefaad195ea4759063785c5e263ee7a01409ae9aa2cdc1037a41db664df28b1ef` | 10029419 |
| `JoinSplitVerifierAdapter` | `0x0502947102a99Ce534410C9C46E4F9dc3AE2d654` | `0x7983b7f0d1e14d771c1d62935c73601e2cb179dfc7026d447578d90dd81d7cfc` | 10029419 |

All six transactions succeeded (status `0x1`), using 6,940,704 gas in total.

## Checks at Deploy

- Code sizes on chain: vault 12,614 bytes; DealClaimPlonkVerifier 6,910; JoinSplitPlonkVerifier 7,140; each adapter 1,084; MockQUSDC 1,703.
- Read back from chain: `settlementToken()` is MockQUSDC; `zkVerifier()` is `ZKDealVerifierAdapter`; `joinSplitVerifier()` is `JoinSplitVerifierAdapter`; `MAX_LEG_SIGNERS()` is 16; each adapter's `plonk()` is its PLONK verifier; MockQUSDC `decimals()` is 6 and `symbol()` is `mQUSDC`.
- Constructor arguments, for verification: `ZKDealVerifierAdapter(0xce76b666A5D823C4AA317fbe389Ed0959D585452)`, `JoinSplitVerifierAdapter(0x1e7e99e8c1baf6B3c826d2fCA9e7b0dAd09e31a7)`, `ConfidentialDealVault(0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e, 0x1626Bf99Be5163864fFEB002ef856E0b7b39b9F6, 0x0502947102a99Ce534410C9C46E4F9dc3AE2d654)`.
- Re-checked on 2026-11-28 after the four flows: all 19 transactions in this record have status `0x1`, the readback above still holds, and the deployer holds 1.444 QIE on 1983 and 0 QIE on 1990.

## Blockscout Verification: Pending

- Nothing is published. I did not submit verification for this deployment, because the explorer did not list any of the six addresses as contracts. At 2026-11-28 18:15:45 UTC, and again at 18:20:48 UTC, `GET /api/v2/addresses/<address>` returned `is_contract: false` for all six. Earlier attempts on the first 2026-11-28 deployment failed with `Could not detect deployment: The address is not a smart contract`.
- The explorer index has gaps. `GET /api/v2/main-page/indexing-status` reports `finished_indexing: false` and `indexed_blocks_ratio: 0.98`. Of blocks 10029395 to 10029444, the explorer has 3 (`10029406`, `10029420`, `10029442`). The RPC shows transactions in several of the missing blocks, including `10029418` and `10029419`.
- The first deployment's creation block, `10027510`, is also missing from the explorer. That deployment's vault is the only one of its six contracts the explorer lists (`is_contract: true`, unverified, creator unknown).
- Next step: once the explorer lists the six addresses, run `forge verify-contract` for each with `--chain-id 1983 --verifier blockscout --verifier-url https://testnet.qie.digital/api/`, using the constructor arguments above.

## Live Flows

All four flows exited `0` and printed their own success markers. The deployer balance was 1.596 QIE before the deploy and 1.444 QIE after the flows.

### 1. Rehearsal (`api/scripts/testnet-rehearsal.ts`): `REHEARSAL_SUCCESS`

- Deal `CHARTA-REHEARSAL-1795888961365`. Leg 0 pays `supplier.qie` 25.00 MockQUSDC.
- Mint: `0xcd079aa045f75e5edd011357c4b2fca6e40259a9245cdbac990a8a11930d92c0`
- `createAndFundDeal`: `0x5bfeedb6c70e76c190939190413dd0dbe494acff305c6d8c63f8eed7d750c32f`
- Mandates and claim approval: `0x8b851f33019ec98f3e63d6c9aa6e0b70b81b13d299c72cefed15b7d7b5980805`
- Relayed `claimToStealthBySig`: `0xfd33488bf8e55d60f9469a01b1f0243437b7a7c6701a354e6afb6a0cb220961d`. The stealth address holds 25,000,000 base units.
- Receipt (`camt.054`, 971 bytes) verified. Dossier status `SETTLED`. `POST /api/deals/:id/joinsplit` returns HTTP 409 for this API deal.

### 2. Five-wallet import/export (`api/scripts/business-flow-import-export.ts`): `BUSINESS_FLOW_SUCCESS`

- Deal `IMPORT-PO-1795889126408`: 3 legs (70.00 Factory, 20.00 Freight, 10.00 Margin), 100.00 MockQUSDC.
- Gas top-up for `qa.qie`: `0x22c0b2aeb0d094d650d9a45bf793386f3367cae885f9f1202263271e423023cb`
- One-transaction funding: `0xac89b4ae9186b3db605262de9d19698bde89ae55927b560a86a5fa4ef4b6ea99`
- Leg 0 relayed stealth claim, 70.00 to `supplier.qie`: `0x763ff7d47dc8519e988a44c187c4ea21abff72a6b7f05b466467c2959cc510b9`
- Leg 1 relayed stealth claim, 20.00 to `freight.qie`: `0x8f4ff65b23a9dcb6b40e4a0f4f143c3682a193e13128e222c84c5520cd1402ae`
- `freight.qie` reading the leg 0 receipt returns HTTP 403. The `auditor.qie` dossier status is `PARTIALLY_SETTLED` because leg 2 is open.

### 3. Stealth claim and PLONK deal claim (`scripts/testnet-e2e.mjs`): `LIVE QIE TESTNET (1983) E2E COMPLETE!`

- Deal `DEAL-T1983-1795889322673`, leg 0 funded: `0x2ef2f137976e2ee4ef79a2d068fd7644d3ed437bf837cbc40969fef55b5a9ccc`
- Outsider `GET /api/deals/:id/view` returns HTTP 404.
- Relayed `claimToStealthBySig`, 10,000.000000 mQUSDC: `0xcc01e909ff3baaafab9202672a0832264fe3b1a128a790f86a7f24d9863d7433`
- PLONK `claimWithZKProof` on an on-chain-only deal, 5,000.000000 mQUSDC, nullifier spent: `0xd19101e0e7c6c05c997296f263ff988cfb8ef8563b96ffb5d2f6475ea7af4769`
- Scoped ISO 20022 receipt: HTTP 200.

### 4. PLONK JoinSplit (`scripts/testnet-joinsplit-e2e.mjs`): `LIVE TESTNET 1983 PLONK JOINSPLIT + ENCRYPTED TRANSFER VERIFIED!`

- On-chain-only deal funded with 10,000.000000 mQUSDC: `0x66ae268d3256d5840d44149d8966b32e569d5e2102825d3384d459cd8102188f`
- `transferConfidentialNoteWithZKProof`: `0x0a7b38157281b6e689b2fe71f58c24642ad982c0c3e702a56646959e4bbd4412`. ERC-20 `Transfer` logs in that transaction: 0.
- The subcontractor decrypts its note to 6,000.000000 mQUSDC. Both output commitments are active, and the input nullifier is spent.

## Notes

- API-created deals take payouts only. Their legs use keccak256 commitments, which the JoinSplit circuit cannot prove, so `/joinsplit` returns HTTP 409 for them. The confidential split runs on-chain against a deal built with Poseidon commitments.
- The deployer held 0 QIE on `1990` at the last check, so the mainnet deployment stays blocked.

## Superseded (do not use)

- First 2026-11-28 deployment: vault `0xF72c9FaFabb8874269040FBb59b69FA685Eca365`, MockQUSDC `0xc20bf12dE2FfcAa6599937051F7e345C6C8f293b`. Record: [`TESTNET-1983-REDEPLOY-2026-11-28.md`](TESTNET-1983-REDEPLOY-2026-11-28.md).
- 2026-11-26 redeploy: vault `0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8`, MockQUSDC `0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09`.
- First deployment (2026-11-26): vault `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`, MockQUSDC `0xc50fEcd59F93458C296103aE69c8Ef88737e2586`.

Data on the superseded contracts does not carry over. Re-verify any payout recorded there against the new vault.
