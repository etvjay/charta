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
