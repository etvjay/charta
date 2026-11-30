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

Mainnet (1990): not deployed. Each mainnet transaction needs the user's exact approval.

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

Mainnet: not published yet, because the registry is not deployed there.

## Live scan (Task 5)

On QIE Testnet, the scan from the deploy block (10029419) read 103 vault logs in 4 chunks of 10,000 blocks. Each `eth_getLogs` chunk took 0.4 to 1.5 seconds. On mainnet, from block 12241611, it read 16 logs in 5 chunks.

## Note index (Task 14)

The public endpoint `GET /v1/chain/encrypted-notes` is built and tested. It is not deployed. The Transfers page falls back to the chain when the index does not answer, so claims do not depend on it. In QA, the browser also could not reach the production API from the local origin (CORS errors), so the index and deal reads fell back to the chain. This affects local QA only.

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
| 5 | two-wallet-1796063949936.json | All 19 checks passed, including the resend and the revoke measurement. |

Run 5 used a deal of 0.02, a split of 0.005, and a resend of 0.002 QUSDC. The creator went from 103.912 to 103.892 QUSDC, and the recipient went from 0.016 to 0.021 QUSDC.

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

## Gaps

- The real-wallet check (QIE Wallet, Keplr, Bitget, OKX) is not run.
- The mainnet registry is not deployed, and no mainnet QA deal has run.
- The note index is not deployed, so its browser path was not exercised.
