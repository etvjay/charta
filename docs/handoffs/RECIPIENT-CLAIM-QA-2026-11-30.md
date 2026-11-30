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
