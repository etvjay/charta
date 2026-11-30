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

Mainnet: not published yet. The mainnet registry is deployed now, so the first real mainnet publish will come from the mainnet two-wallet QA run.

## Live scan (Task 5)

On QIE Testnet, the scan from the deploy block (10029419) read 103 vault logs in 4 chunks of 10,000 blocks. Each `eth_getLogs` chunk took 0.4 to 1.5 seconds. On mainnet, from block 12241611, it read 16 logs in 5 chunks.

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
| 6 | two-wallet-1796067501237.json | **23 checks pass, 12 transactions all status 1.** Every check is scoped to this run's deal ID, and the claim is verified against the chain. |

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

The harness takes `NETWORK=mainnet` to run against QIE Mainnet (1990), the vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`, and the registry `0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00`. The mainnet run has not been done yet. On mainnet the harness sends no funds of its own: the creator must already hold the deal amount in QUSDC and both wallets must hold QIE for gas, and the run stops if they do not. `PREFLIGHT=1` runs the read-only checks and stops before any page opens.

The funding plan and the exact run command are in [HANDOFF-2026-11-30-2000.md](HANDOFF-2026-11-30-2000.md).

## ZK verifiers on both networks

The vault's `zkVerifier` and `joinSplitVerifier` are the small adapter contracts, 1,085 bytes of deployed code each. Each adapter holds the address of the real verifier, and each of those is a full PLONK verifier: 6,911 bytes for the deal claim verifier and 7,141 bytes for the JoinSplit verifier. The same sizes appear on testnet and mainnet, so the ZK path is live on both chains.

## Gaps

- The real-wallet check (QIE Wallet, Keplr, Bitget, OKX) is not run.
- No mainnet QA deal has run yet, so no mainnet note key has been published.
- The mainnet registry publish has not happened, so the browser path with a real published key on mainnet is not exercised.
