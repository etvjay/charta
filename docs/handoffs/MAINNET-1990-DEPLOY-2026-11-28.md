# Handoff Record: QIE Mainnet (`1990`) Deployment, 2026-11-28

- **Network:** QIE Mainnet (`chainId: 1990`, RPC `https://rpc1mainnet.qie.digital`, explorer `https://mainnet.qie.digital`)
- **Deployer:** `0xfE12519c292C6Cdb7b9f22E49987e82B5CCb1303` (keystore not committed; password file never printed)
- **Approval:** the user approved this broadcast on 2026-11-28 after a dry run (estimate 0.017 QIE).
- **Settlement token:** the official QUSDC `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` (6 decimals). No mock is deployed on 1990.
- **Compiler:** solc `0.8.24`, `evm_version = "paris"`, optimizer runs `200`
- **Command (from `contracts/`):** `forge script script/DeployQIE.s.sol:DeployQIE --rpc-url https://rpc1mainnet.qie.digital --account qie-deployer --password-file <password file> --broadcast`
- **Broadcast backup:** `/home/ubuntu/broadcast-backups/mainnet-1990-2026-11-28`

## Deployed Contracts

| Contract | Address | Creation tx | Block |
|---|---|---|---|
| `DealClaimPlonkVerifier` | `0xc50fEcd59F93458C296103aE69c8Ef88737e2586` | `0x23d19ce39fc27922bbb4126b2981d6766506c287fd42dbabf516e1b0968a2901` | 12241610 |
| `ZKDealVerifierAdapter` | `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097` | `0x96ad6e9e5c5d24ef0fc458bb4a2d5be89b752d1f032fdf7f6ccc763c29e4fe05` | 12241611 |
| `JoinSplitPlonkVerifier` | `0x9DD950E5982E8baa0A09A212135C99eb6225e24D` | `0x4d9495187878c1e4e6c65aadc77bc6cc707ceaf0c1db00f350b265314b132bdd` | 12241611 |
| `JoinSplitVerifierAdapter` | `0x0DF2bb94d8F079514c37a736D1b7AbE75D3Fc03C` | `0xb4534c33e41495ef3ef8ff5bb7def99479e81f064232ed1751c89e3add1b01a0` | 12241611 |
| `ConfidentialDealVault` | `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f` | `0xe57df1a8082e169f754bf125cb49883637c81f7ec2774650c8bebd4678ffe65a` | 12241611 |

All five transactions succeeded (status `0x1`), using 6,519,684 gas in total.

## Checks

- Code is present at all five addresses.
- Read back from chain: `settlementToken()` is the official QUSDC; `zkVerifier()` is `ZKDealVerifierAdapter`; `joinSplitVerifier()` is `JoinSplitVerifierAdapter`.
- Blockscout (`https://mainnet.qie.digital/api/`): all five contracts report `is_verified: true`, compiler `v0.8.24+commit.e11b9ed9`, EVM `paris`.
- Constructor arguments: adapters take their PLONK verifier; the vault takes (QUSDC, `ZKDealVerifierAdapter`, `JoinSplitVerifierAdapter`).

## Not done

- No live mainnet deal has been run. That needs QUSDC in a funded wallet and a separate approval.
- Residual risks are unchanged: immutable verifiers, GPL verifiers, spend-ownership gap, public claim payouts. See `RESIDUAL-RISK-2026-11-28.md`.
