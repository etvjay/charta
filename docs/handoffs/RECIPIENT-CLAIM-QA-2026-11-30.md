# Recipient claim QA, 2026-11-30

This file records the build and QA of recipient claims. Plan: `docs/superpowers/plans/2026-11-30-recipient-claim.md`. Spec: `docs/superpowers/specs/2026-11-30-recipient-claim-design.md`. No private key, note key, or plaintext note appears here.

## Note key registry on QIE Testnet (1983)

| Item | Value |
| --- | --- |
| Contract | NoteKeyRegistry (no constructor arguments, no owner) |
| Address | 0xCDb3519c7644Cd5B07e21391C1E73547a5ba41D6 |
| Deploy transaction | 0x2da98d5652a96e4d7eabab3a47f1a361245ac5cf377e4b80977c2ed0da1231e7 |
| Block | 10066821 |
| Deployer | 0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303 (keystore `qie-deployer`) |
| Gas used | 550,229 (script estimate 715,297) |
| Deployer balance before the deploy | 0.544 QIE |
| Deployed code | 2,303 bytes |
| Zero-key lookup | `walletOf` with 33 zero bytes returns the zero address |

Commands used:

```sh
forge script script/DeployNoteKeyRegistry.s.sol:DeployNoteKeyRegistry --fork-url https://rpc4testnet.qie.digital
forge script script/DeployNoteKeyRegistry.s.sol:DeployNoteKeyRegistry --rpc-url https://rpc4testnet.qie.digital --account qie-deployer --password-file <deployer password file> --broadcast
```

The first command is the dry run. The second is the broadcast. The password file path is not recorded here.

Mainnet (1990): deployed at `0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00`. Block 12288187, gas 550,229, status 1, deployer `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` (keystore `qie-deployer`). The deployed code is 2,303 bytes, the same as testnet. Backup: `~/broadcast-backups/mainnet-1990-registry-2026-11-30/run-latest.json`. Each mainnet transaction needs the user's exact approval.

## Read endpoints (Task 4)

Checked 2026-11-30 from the app's origin (`https://charta.pages.dev`). Each endpoint answered a CORS preflight (`OPTIONS`) with status 204 and `Access-Control-Allow-Origin: *`. Each one also returned its network's chain id from `eth_chainId`.

| Endpoints | CORS preflight | eth_chainId |
| --- | --- | --- |
| `https://rpc1testnet.qie.digital` to `rpc5testnet` | 204, origin allowed | `0x7bf` (1983) |
| `https://rpc1mainnet.qie.digital` to `rpc5mainnet` | 204, origin allowed | `0x7c6` (1990) |

Testnet `rpc6` did not answer, so `ui/src/chain/readRpc.ts` leaves it out. A live read through `withReadRetry` on the same day returned testnet block 10066966 and mainnet block 12284223, with the chain ids above.

## Publish the note key (Task 11)

`scripts/qa/publish-note-key-gas.mjs` ran on QIE Testnet from the testnet QA wallet, `0x71311E125049C169151AA65cf22fe291463B3b81`. That wallet had no published key before the run, so the first publish is a true first publish. The script publishes twice and prints the gas each publish used.

| Publish | Transaction | Gas used | Gas limit | Fee (QIE) |
| --- | --- | --- | --- | --- |
| First | 0x0e113a87bf48759265d1e52c527a4a2c4d241c6da5d4442030911f10111c89f9 | 120,673 | 120,673 | 0.000000000000844711 |
| Republish | 0x7beb73765538b539804c1741a256bb307b6943e67c7bc183987951088b61cb07 | 41,776 | 44,576 | 0.000000000000292432 |

The read-back matched the derived key. The testnet gas price was 7 wei. The larger publish used 120,673 gas, so `FALLBACK_GAS.publishNoteKey` is 250,000, which is at least twice that value.

Mainnet: published in the mainnet two-wallet QA run 8, in transaction `0xe5217d2e6fa1280d8388eb5b2c587e89bf2782114828e789179e60b922706586` (block 12289813), with 44,578 gas used. The registry mapped the key back to the recipient wallet, which the run checked on chain.

## Live scan (Task 5)

On QIE Testnet, the scan from the deploy block (10029419) read 103 vault logs in 4 chunks of 10,000 blocks. Each `eth_getLogs` chunk took 0.4 to 1.5 seconds. On mainnet, from block 12241611, it read 16 logs in 5 chunks.

The mainnet chunks are much slower than the testnet ones. A wide historical `eth_getLogs` took about 23 seconds on rpc1, 17 on rpc2, 8 to 10 on rpc3, 1 on rpc4 and 0.6 on rpc5. Reading the endpoints one after another made the mainnet scan take 108.8 seconds. Reading them all at once and keeping the first answer takes 9.8 seconds for the same range. That change is described under "Mainnet two-wallet QA" below.

## Note index (Task 14)

The public endpoint `GET /v1/chain/encrypted-notes` is built, tested, and deployed on both Railway services. The testnet service answers it on `https://api-production-7c54ca7b.up.railway.app` and the mainnet service on `https://api-mainnet-production-e475d12f.up.railway.app`, both with status 200 and CORS allowed. The Transfers page falls back to the chain when the index does not answer, so claims do not depend on it. In the earlier local QA, the browser could not reach the production API from the local origin, so the index and deal reads fell back to the chain. This affects local QA only.

## Revoke mandate (Task 15)

| Run | Gas estimate | Gas used | Status | Transaction |
| --- | --- | --- | --- | --- |
| 4 | 38,866 | 38,866 | 1 | 0x76da53aca66ba0eb3c020c032521b895836fdedabd34086416f1a7045094a509 |
| 5 | 38,866 | 38,866 | 1 | 0x8852fc3d69eb414cbae65258c6a3455e5cf908f3edc67468b47f1753ce9f2b58 |

`FALLBACK_GAS.revokeMandate` is 78,000, twice the measured gas rounded up. The fallback is used only when the official RPC cannot estimate a call.

## Two-wallet QA (Task 15)

The harness is `scripts/qa/qa-two-wallet.mjs`. It runs the built UI in headless Chromium with two stub wallets. The creator funds a deal and pastes only the recipient's note key. The recipient publishes its key and claims. Both keys are read from files and never printed.

| Run | Output | Result |
| --- | --- | --- |
| 1 | two-wallet-1796060555905.json | Partial. The creator's own change note showed under Notes for you after a reload. Fixed in ddcb063. |
| 2 | two-wallet-1796061766571.json | The reload checks passed after the fix. Stopped at the creator's resend. The cause was not recorded. |
| 3 | two-wallet-1796062219293.json | A Puppeteer protocol timeout (180 seconds) during the claim. |
| 4 | two-wallet-1796062510876.json | 15 checks passed, including both refusals and the reload of the change note. The resend transfer was confirmed on chain (blocks 10069587, 10069589, 10069596, all status 1), but the page did not show the reduced change note within 15 minutes. |
| 5 | two-wallet-1796063949936.json | Reported ALL PASS, but the result was **false**. See the section below. |
| 6 | two-wallet-1796067501237.json | **23 checks pass, 12 transactions all status 1.** Every check is scoped to this run's deal ID, and the claim is verified against the chain. Testnet. |
| 7 | two-wallet-1796068871855.json | **Failed on mainnet.** 11 checks passed, then the creator's note recovery after a reload timed out. The cause was a slow chain scan, not a wrong answer. See below. |
| 8 | two-wallet-1796071548827.json | **25 checks pass on mainnet, 12 transactions all status 1.** Verified against the chain independently. |
| 9 | two-wallet-1796073414645.json | **23 checks pass on testnet against the deployed build**, 12 transactions all status 1. Verified against the chain independently. See below. |

## Run 9, against the deployed build

Run 9 ran on QIE Testnet at 21:16 UTC, against the live site after the docs deployment, so it exercised the exact build a visitor gets. 23 checks passed, 12 transactions all with receipt status 1, no page errors and no console errors. Deal `0x10d0c39bb64ab13f210963bda392dca2dd7cf8c8b16b17d80e2bba582bd6d38f`.

The same independent check was run against the chain, decoding the transactions from the RPC rather than trusting the harness: all 12 transactions are mined with status 1, the funding transaction carries that deal ID and an amount of 10,000 base units, every later vault write carries the same deal ID, the claim spends the first split's first output commitment for 4,000 base units to the recipient wallet, the second split spends the change note, the chain shows one anchored receipt with the claim's nullifier, the nullifier reads as spent, and the token moved 4,000 base units to the recipient. The recipient's balance went from 25,000 to 29,000 base units.

| Run 9 write | Gas used |
| --- | --- |
| Creator approve | 46,107 |
| Creator create and fund deal | 239,171 |
| Creator grant mandate (two) | 122,355 each |
| Creator approve transfer | 135,996 |
| Creator split | 505,073 |
| Creator grant mandate | 40,326 |
| Creator approve transfer | 82,108 |
| Creator resend | 511,113 |
| Recipient publish note key | 44,578 |
| Recipient approve transfer | 126,000 |
| Recipient claim | 438,103 |

## Run 5 was a false PASS

Run 5 reported 19 passing checks, but the split was never sent on chain. There was no `transferConfidentialNoteWithZKProof` transaction and no `EncryptedNoteCreated` event in the block range of that run. The recipient's claim (transaction `0x67d2c010...`, block 10069907) spent commitment `0x2d90b030...`, which belonged to an older deal created at block 10069486, not to run 5's deal `0x09cb7e3e...` funded at block 10069885.

The cause was in the harness, not in the app. The page checks looked for amount text such as "0.015 QUSDC in deal", and that text was present on notes left by earlier runs, so a run with no split at all could pass.

The harness was rewritten so that every page check selects the row of the run's own deal ID (`li:has([title="<dealId>"])`), the split is counted only after its transaction is mined with status 1, and the claim is checked to be for this deal, to spend the commitment the split created, and to carry the split amount.

## Run 6, verified against the chain

Run 6 started 19:38:21 UTC and finished 19:42:39 UTC (4.30 minutes) on QIE Testnet. Deal 0.01 QUSDC, split 0.004, resend 0.001, 0.05 days. Deal ID `0x136eeecfd87e13996cfbf2f05168b8d35f1065ea2bab46688bdcab558a669273`.

The transactions were decoded again straight from the RPC, independently of the harness output:

- The `createAndFundDeal` input decodes to that deal ID and an amount of 10,000 base units (0.01 QUSDC).
- The split and the claim both carry that deal ID.
- The claim's commitment is `outCommitments[0]` of the split, so it spends the note this run's split created.
- The claim amount is 4,000 base units, the 0.004 QUSDC split.
- The claim's stealth address is the recipient wallet.
- The resend carries the same deal ID and spends `outCommitments[1]`, the change note.
- All 12 receipts have status 1.

| Run 6 write | Gas used | Gas limit |
| --- | --- | --- |
| Creator approve | 46,107 | 92,214 |
| Creator create and fund deal | 239,171 | 478,342 |
| Creator grant mandate (two) | 122,355 each | 244,710 each |
| Creator approve transfer | 135,984 | 271,968 |
| Creator split | 504,559 | 1,009,118 |
| Creator grant mandate | 40,326 | 80,652 |
| Creator approve transfer | 82,108 | 164,216 |
| Creator resend | 510,623 | 1,021,246 |
| Creator revoke mandate | 38,866 | 38,866 |
| Recipient publish note key | 44,578 | 89,156 |
| Recipient approve transfer | 126,000 | 252,000 |
| Recipient claim | 437,931 | 875,862 |

Earlier run 5 figures, for reference only: deal 0.02, split 0.005, resend 0.002 QUSDC. The creator went from 103.912 to 103.892 QUSDC, and the recipient went from 0.016 to 0.021 QUSDC.

| Run 5 write | Gas used | Gas limit |
| --- | --- | --- |
| Creator approve | 46,107 | 92,214 |
| Create and fund deal | 239,171 | 478,342 |
| Grant mandate (two grants) | 122,355 each | 244,710 each |
| Approve transfer | 135,996 | 271,992 |
| Recipient publish | 44,578 | 89,156 |
| Recipient approve transfer | 126,000 | 252,000 |
| Recipient claim | 437,883 | 875,766 |

Runs 2 and 4 stalled at the resend step, and run 5 did not, with the same build. The page state was not recorded in runs 2 and 4, so the cause is not known. The harness now waits up to 5 minutes for the resend and records page samples when it fails.

Run 5 ran on the build before the revoke fallback change. That change alters only a fallback limit, so it does not affect these runs. Resend notes from runs 4 and 5 remain unclaimed in the recipient QA wallet.

## Mainnet two-wallet QA

The harness takes `NETWORK=mainnet` to run against QIE Mainnet (1990), the vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`, and the registry `0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00`. On mainnet the harness sends no funds of its own: the creator must already hold the deal amount in QUSDC and both wallets must hold QIE for gas, and the run stops if they do not. `PREFLIGHT=1` runs the read-only checks and stops before any page opens.

### Run 7 failed on a slow scan, not on a wrong answer

The first mainnet run, `two-wallet-1796068871855.json`, started 20:01:11 UTC and stopped after 11 checks with "Waiting failed: 300000ms exceeded" at "creator recovers the first note after a reload, before any split". The deal was `0x1d9138419d58bfa9de30ec70123fb5f947d529ff493246bdd7fbf139e7d080bd`. The creator's approve, `createAndFundDeal` and `grantMandate` were mined at blocks 12289082, 12289084 and 12289086, and the recipient's registry publish was mined at block 12289078. There were no page errors and no console errors.

The events were on chain and the page's topics matched them, so this was a speed problem. The cause was in the read helper:

- `claimScan` is React state, so every reload rescans from `chain.deployBlock` (mainnet 12241611) to the head in 10,000 block chunks.
- `withReadRetry` tried the endpoints one after another with a 15 second timeout each.
- A wide historical `eth_getLogs` took about 23 seconds on rpc1, 17 on rpc2, 8 to 10 on rpc3, 1 on rpc4 and 0.6 on rpc5.

So every chunk burned about 22 seconds before it reached a fast endpoint. Measured: a five chunk scan took **108.8 seconds** with the ordered retry, and **5.1 seconds** when every endpoint was asked at once.

### The fix: ask every endpoint at once

`withReadRace` in `ui/src/chain/readRpc.ts` sends the read to every endpoint at the same time with `Promise.any` and keeps the first answer that arrives. A failed round still calls every endpoint, and the rounds repeat like the ordered retry does. Single value reads keep the ordered retry, because those are cheap and the first answer is usually fine.

The log read in `ui/src/transfers/claims.ts` now uses the race. Measured on mainnet after the fix: the full range from 12241611 to the head took **9.8 seconds** and found the run's deal event. The fix is commit `2bf8235`, and the live site runs that build.

### Run 8 passed on mainnet, verified against the chain

`two-wallet-1796071548827.json`, started 20:45:48 UTC, finished 20:49:33 UTC (3.75 minutes). **25 checks, 0 failures, 12 transactions all status 1**, no page errors, no console errors. Deal 0.01 QUSDC, split 0.004, resend 0.001, 0.05 days. Deal ID `0x048a47164d0fe4d6eab6f73a80805b9ae65f501d2d30b72b941724f337bccc78`.

The transactions were decoded again straight from the RPC, independently of the harness output:

- All 12 transactions exist on chain, are mined, and have receipt status 1.
- The `createAndFundDeal` input decodes to that deal ID, with an amount of 10,000 base units (0.01 QUSDC).
- Every later vault write (both grants, both approvals, both transfers and the claim) carries that same deal ID.
- The claim's commitment equals `outCommitments[0]` of the first split, so it spends the note this run's split created.
- The claim amount is 4,000 base units, the 0.004 QUSDC split.
- The claim's stealth address is the recipient wallet `0x0816b6f6ffADD8ace6d84733D6d48CCd70A38285`.
- The second split spends `outCommitments[1]` of the first split, the change note.
- The chain shows one `ConfidentialReceiptAnchored` for this deal, with an amount of 4,000 and the claim's nullifier.
- The chain shows the note spent for this deal, and `isNullifierSpent` returns true for the claim's nullifier.
- The token transfer of 4,000 base units went to the recipient wallet.

| Run 8 write | Gas used | Gas limit |
| --- | --- | --- |
| Creator approve | 46,937 | 93,874 |
| Creator create and fund deal | 240,618 | 481,236 |
| Creator grant mandate (two) | 122,355 each | 244,710 each |
| Creator approve transfer | 135,996 | 271,992 |
| Creator split | 503,237 | 1,006,474 |
| Creator grant mandate | 40,326 | 80,652 |
| Creator approve transfer | 82,108 | 164,216 |
| Creator resend | 510,219 | 1,020,438 |
| Creator revoke mandate | 38,866 | 38,866 |
| Recipient publish note key | 44,578 | 89,156 |
| Recipient approve transfer | 125,976 | 251,952 |
| Recipient claim | 454,239 | 908,478 |

The transaction hashes, so a reviewer can check them on the explorer:

| Run 8 write | Transaction | Block |
| --- | --- | --- |
| Creator approve | 0x989cec59feb5bb82e73a431f6791fe974685108f0d5270468e04b9f9132c15b7 | 12289817 |
| Creator create and fund deal | 0x2c4df882b03c8074b408eb51b85490b961643e75d1bb4e262e091656bd7dcf68 | 12289818 |
| Creator grant mandate | 0x9c1b0f7528c021f249aa228b590b0b9c22aed32cd637690d75999641cfaf5782 | 12289819 |
| Creator grant mandate | 0x4e2d3b2678a2854450834d6958772e4e908984a7e7ed31f794e22ea515d0d144 | 12289825 |
| Creator approve transfer | 0x01e4ad27400956bbd1869d2546e0cd962cb1d5293be144b018ab300f2f30305b | 12289828 |
| Creator split | 0xd85ac37e3dc7a7fd9110030eeac262f9471ded19924addd4d08785cbab20d73a | 12289837 |
| Creator grant mandate | 0xabced69436ccb19dba57aed10ed11646e9bade098b56f1e53b86275847970dac | 12289855 |
| Creator approve transfer | 0xe5538e0506aee3b9e7ff507d4ca7f87d861721351a99f8f1526f2871b0203a10 | 12289857 |
| Creator resend | 0xaa848876c213ed9edd37b7593f533ddcf11ec4e0f8f45ebbde68242697d17a48 | 12289868 |
| Recipient publish note key | 0xe5217d2e6fa1280d8388eb5b2c587e89bf2782114828e789179e60b922706586 | 12289813 |
| Recipient approve transfer | 0x4bfdb4e5314b3ad18e5bcfdbae32bd161a15352672fbafcbeeaf8e86d6172377 | 12289843 |
| Recipient claim | 0x5733e485b96724daef43d0a0ea2db340c2c148fe9ebfe6f24ccae53b06c75a17 | 12289849 |

This is the first real mainnet registry publish and the first mainnet recipient claim.

### Mainnet funding

F1 to F3 were sent with the user's approval at 19:56 UTC, from the deployer `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303`:

| ID | To | Amount | Transaction | Block |
| --- | --- | --- | --- | --- |
| F1 | creator | 0.01 QIE | 0xd787fd1c... | 12289064 |
| F2 | recipient | 0.01 QIE | 0x8177c9c8... | 12289066 |
| F3 | creator | 0.01 QUSDC | 0xb7944f15... | 12289068 |

The failed run spent the creator's QUSDC on its deal, so the creator was topped up before run 8, again with the user's approval: 0.01 QIE in transaction `0x1b579f51314e0fb895367b14133dd87ea9acf5215e47f3db385332bccac6410e` (block 12289804) and 0.01 QUSDC in transaction `0x57854f4b3900659b78f3251a4eecbf1cd0dbec97c40291942fee946354317197` (block 12289806). Both have status 1.

## ZK verifiers on both networks

The vault's `zkVerifier` and `joinSplitVerifier` are the small adapter contracts, 1,085 bytes of deployed code each. Each adapter holds the address of the real verifier, and each of those is a full PLONK verifier: 6,911 bytes for the deal claim verifier and 7,141 bytes for the JoinSplit verifier. The same sizes appear on testnet and mainnet, so the ZK path is live on both chains.

## Gaps

- The real-wallet check (QIE Wallet, Keplr, Bitget, OKX) is not run.
- The mainnet scan still reads the whole range from the deploy block on every reload. The race made it fast enough (9.8 seconds), but the scan itself is not cached on chain.
- The chain head and the chain logs are read from different endpoints. Measured on mainnet, the five endpoints' heads differ by 0 to 1 block, and a log read whose `toBlock` is past an endpoint's own head returns what it has with no error. A block in that window can be missed, and the scan moves past it. This predates the read race, which does not make it worse.
- Both mainnet QA deals keep their unclaimed rest until they expire. `refund-sweep-mainnet-qa.mjs` refunds both and sweeps the QA key back to the deployer.
