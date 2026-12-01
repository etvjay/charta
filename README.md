# Charta — Confidential Multiparty Deal Settlement on QIE

**Confidential multiparty deal sheets on one shared transaction.**

Built for **QIE Hackathon 3.0 (Mainnet Edition)** — **Commerce & Real World** / **DeFi & Financial Infrastructure**.

## Try it (hosted)

- **Web app:** https://charta.pages.dev. Connect QIE Wallet on testnet (1983) or mainnet (1990), using the toggle in the app's top bar. No API key or URL. The Transfers page has a **Get 100 test QUSDC** button.
- **SDK:** `npm install charta-sdk ethers`, then `new ChartaClient({ signer })`. No URL or key: it finds the hosted API.
- **MCP server:** `npx charta-mcp-server` with only `CHARTA_SIGNER_PRIVATE_KEY` set.
- **Who runs it:** the hosted APIs (testnet 1983 and mainnet 1990) are run by the Charta project on Railway. Mainnet moves real QUSDC. That operator can read the deal fields it stores. Run your own API (`npx charta-api`) to be your own operator.

Coordinate multi-party B2B deals on **one shared transaction**. Scoped API views keep margins, unit prices, and unrelated legs away from counterparties who should not see them. Chain observers are not covered by scoped views. See [What is public](#what-is-public).

## Architecture
- **`contracts/` (Foundry, `solc 0.8.24`, `evm_version = "paris"`, no `PUSH0`):**
  - [`ConfidentialDealVault.sol`](contracts/src/ConfidentialDealVault.sol) — One-tx 6-decimal QUSDC deal funding, opaque leg commitments & nullifiers, scoped `AuthorityMandate` (leg bitmask, spending cap, expiry, instant `revokeMandate`), per-transfer approvals (`approveTransfer`: each approval covers one exact transfer digest, and distinct signers per leg are capped at 16), ERC-5564-style stealth claims (`claimToStealth`, `claimToStealthBySig`), a 1-in-2-out confidential JoinSplit (`transferConfidentialNoteWithZKProof`), and `claimWithZKProof`. Proofs are PLONK, verified by immutable verifier contracts passed to the constructor.
- **`api/` (Fastify + TypeScript + `node:sqlite`):**
  - Dual-factor auth (`x-api-key` + EIP-191 wallet signature + `x-auth-nonce` replay cache).
  - Scoped subtransaction views (`GET /api/deals/:id/view`) with role-based **field-level redaction**.
  - Non-custodial ECDH stealth address derivation (`src/crypto/stealth.ts`) & Merkle inclusion proofs (`src/crypto/merkle.ts`).
  - Scoped verifiable receipts (`GET /api/deals/:id/receipt`) in JSON and ISO 20022 `camt.054.001.08` XML.
  - Optional QIE Pass HMAC adapter & Mainnet QIEDEX `QIE -> QUSDC` swap quote adapter.
  - API-created deals are payout-only. See [Known limits](#known-limits).
- **`ui/` (Vite + React + TypeScript):**
  - Marketing site and docs shell (`npm run dev`, `npm test`), with a role-picker preview that uses labeled illustrative data. The app has separate pages (`/app` for your deals, `/app/deals/new`, `/app/deals/:id`, and `/app/deals/:id/legs/:n`). The wallet button in the top bar links QIE Wallet (EIP-6963 `me.qiewallet` / `window.qie`), needs no API key when the API runs with `ALLOW_WALLET_ONLY_AUTH=true` (a wallet signature alone, as a limited OPERATOR with no key issuance, webhook, or QIE ID admin rights; off by default), and shows the scoped view for that wallet (each API request wallet-signed, key kept in memory). It also runs the write flows from the wallet: create and fund a deal from a form or raw JSON (QUSDC approve, then `createAndFundDeal`), grant a leg mandate, approve a transfer digest, claim a payout (EIP-712 signature relayed by the API), and read a receipt. The app has its own top bar with the wallet button at the top right and a Testnet/Mainnet toggle. The API URL comes from a public `config.json` (`VITE_CONFIG_URL` at build time), falling back to `VITE_API_URL`. The URL, an optional API key, and contract addresses live under Advanced settings. The deals page lists the deals the API returns for the connected wallet. The Transfers page creates a confidential one-note deal from the wallet and splits notes with a JoinSplit PLONK proof made in the browser (about 30 seconds, 83 MB proving key served from /zk when the circuit build outputs are present). The recipient reads their note from the chain event with a note key derived from a wallet signature. Only the deal creator can move notes in this version, and the sender also learns the recipient note's spend secret. A note can be withdrawn to tokens with a claim PLONK proof made in the browser (about 15 seconds); the amount and the note address become public. The app warns when the wallet is on another chain. Transaction hashes link to the explorer. The network preset covers testnet 1983 and mainnet 1990, and the vault and QUSDC addresses are editable. Set `CORS_ALLOWED_ORIGINS` on the API to the UI origin. Verified end to end in a headless browser against the hosted site and API with a stub wallet, on testnet (connect, mint test QUSDC, fund, split with an in-browser proof, withdraw) and on mainnet (fund, split, withdraw, refund; record in [`docs/handoffs/MAINNET-1990-QA-2026-11-30.md`](docs/handoffs/MAINNET-1990-QA-2026-11-30.md)). Not yet run in the real QIE Wallet.

## Quickstart & Verification

### 1. Smart Contracts (Unit + Red-Team + Invariant Fuzzing)
```bash
cd contracts
forge test -vvv
```

### 2. Business API (Tests, Typecheck, Build)
```bash
cd api
npm install
npm test
npm run typecheck
npm run build
```

### 3. Frontend UI
```bash
cd ui
npm install
npm run build
```

### 4. Deploy & Verify on QIE (Testnet `1983` -> Mainnet `1990`)

The vault's constructor takes the settlement token and two adapter contracts: `ZKDealVerifierAdapter` (deal claims) and `JoinSplitVerifierAdapter` (JoinSplit). Each adapter wraps one immutable PLONK verifier.

```bash
# Import an encrypted deployer key (never commit raw private keys)
cast wallet import qie-deployer --interactive

# Rehearse on QIE Testnet (1983)
cd contracts
forge script script/DeployQIE.s.sol:DeployQIE \
  --rpc-url https://rpc4testnet.qie.digital \
  --account qie-deployer --broadcast

# Verify on Blockscout (Testnet)
forge verify-contract <VAULT_ADDR> src/ConfidentialDealVault.sol:ConfidentialDealVault \
  --chain-id 1983 --verifier blockscout --verifier-url https://testnet.qie.digital/api/ \
  --constructor-args "$(cast abi-encode 'constructor(address,address,address)' <MOCK_QUSDC_ADDR> <ZK_DEAL_ADAPTER_ADDR> <JOINSPLIT_ADAPTER_ADDR>)" --watch

# Deploy to QIE Mainnet (1990) with official QUSDC (0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5)
forge script script/DeployQIE.s.sol:DeployQIE \
  --rpc-url https://rpc1mainnet.qie.digital \
  --account qie-deployer --broadcast

# Verify on Blockscout (Mainnet)
forge verify-contract <VAULT_ADDR> src/ConfidentialDealVault.sol:ConfidentialDealVault \
  --chain-id 1990 --verifier blockscout --verifier-url https://mainnet.qie.digital/api/ \
  --constructor-args "$(cast abi-encode 'constructor(address,address,address)' 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5 <ZK_DEAL_ADAPTER_ADDR> <JOINSPLIT_ADAPTER_ADDR>)" --watch
```

## What is public

**Public on chain:**
- Deal existence and `dealId`, the originator, expiry, and funded total (`DealFunded`).
- Leg count, approval thresholds, `dealRoot`, and leg commitments (hashes).
- Mandates: grantee address, leg bitmask, cap, and expiry (`MandateGranted`). Revocations (`MandateRevoked`).
- Approvals: approver address, transfer digest, and approval count (`TransferApproved`).
- Spent nullifiers (`NoteSpent`) and refunds (`DealRefunded`, with the amount).
- Claim payouts: the amount and the stealth destination appear in the ERC-20 `Transfer`. `ConfidentialReceiptAnchored` carries the amount and nullifier.
- Encrypted output notes of a JoinSplit (`EncryptedNoteCreated`). Only their recipients can read them.

**Hidden from chain observers:**
- Amounts and output recipients of JoinSplit transfers.
- An approver sees only a transfer digest. An approver who must check amounts needs the openings from the party that built the transfer, shared off chain.

**Off chain (API operator):**
- The API operator (whoever runs the API server: the Charta project for the hosted API, you if you self-host) stores the deal records needed for scoped views and receipts, and it can read the fields it stores. Stored in plaintext: the deal's total amount; for each leg, the title, amount, terms (key/value pairs), actor, observer, and approver addresses, actor QIE ID, actor spending public key, redaction lists, and the stealth envelope (stealth address, ephemeral public key, salt, commitment, nullifier). An `encryptedTermsBlob` is stored as sent.
- Scoped views remove term keys by role: `redactedFieldsForActor` applies to the actor, and `redactedFieldsForObserver` applies to observers and approvers. The originator sees every term. Each leg's amount is returned to every role that can see the leg. The stealth envelope goes only to the actor.
- Scoped views limit what each authenticated caller sees. They are access control, not cryptography. Chain observers are not covered by scoped views.

## Privacy model and roadmap

Charta has three privacy layers, and they differ in strength.

1. **Chain observers, confidential transfers.** Cryptographic. After a deal is funded, a JoinSplit transfer shows only note commitments, ciphertext, and a PLONK proof. Amounts and output recipients are hidden. Notes made and proved in the browser never reach the API.
2. **Chain observers, funding and payouts.** Not hidden. The funded total, claim payouts, and withdrawals show their amounts and addresses on the token contract. Each spend also reveals which note it consumes, so spends inside one deal can be linked.
3. **Roles inside an API deal.** Titles and free-text terms can be sealed in the browser (the "Seal titles and terms" option on New deal, or `sealLegTerms` in the SDK). Each role's copy is encrypted to its published note key (ECDH, HKDF, AES-256-GCM), so the operator stores ciphertext only. Amounts, addresses, approvals and the deal root are not sealed: the API stores them in plaintext, filters them per role, and the operator can read them. Unsealed deals are plaintext everywhere, and a bug in the API could expose them. The contracts still stop the API from moving funds: claims need an on-chain mandate, an approval of the exact transfer, and a valid proof. It can censor or delay a relay.

A shielded pool would close the gaps in layer 2 and the spend-authority gap. It is one shared set of notes under a single Merkle root, where a spend proves that it consumes some note in the tree without saying which one.

Note keys: the app derives a v2 note key from a wallet signature (domain and chain bound) and still tries the older v1 key when it scans. The keyring is cached in your browser, encrypted with a non-extractable key. You can export it as a password-protected backup or forget it on this device. Losing the cache never loses funds, because the key can be derived again from the wallet.

Roadmap, not built:
- A shared note tree, so spends are unlinkable and anonymity sets grow with use.
- An owner key inside the circuits, so only a note's recipient can spend it and the sender no longer can.
- Optional viewing keys, so one party's notes can be shown to an auditor.
- Relayed withdrawals, so gas payment does not link wallets.
- Poseidon commitments for API-created legs, so API deals can use confidential transfers.

Entry and exit amounts stay public even in a pool unless deposits use fixed denominations or batching. Each roadmap item needs new circuits or contracts and a security review first.

## Trusted setup
- PLONK keys come from the public Perpetual Powers of Tau: the PSE power-15 file `ppot_0080_15.ptau` (sha256 `4a8eb5a754ed4710d6ad603c2e1a89c72325a448e4474f8694d2c71c7c272f3d`).
- No single-operator ceremony is on the live path.
- Transcript verification with snarkjs passed (`Powers of Tau Ok!`, 2026-11-28).

## Licensing
- Project code is MIT (see [LICENSE](LICENSE), copyright holder "Charta contributors").
- [`contracts/src/verifiers/JoinSplitPlonkVerifier.sol`](contracts/src/verifiers/JoinSplitPlonkVerifier.sol) and [`contracts/src/verifiers/DealClaimPlonkVerifier.sol`](contracts/src/verifiers/DealClaimPlonkVerifier.sol) are generated by snarkjs and carry the **GPL-3.0** header. These two files are GPL-3.0.

## Known limits
- API-created legs use keccak256 commitments, which the circuits cannot verify. `POST /api/deals/:id/joinsplit` returns `409` while the relay is disabled, for every deal, and the relayer is never called.
- API deals are payout-only: `claimToStealthBySig` pays a public amount to a stealth address. Confidential splits need ZK-native deals with Poseidon commitments, created outside the API. See [`scripts/demo-joinsplit-e2e.mjs`](scripts/demo-joinsplit-e2e.mjs) for that flow.
- A leg lists up to 16 signers. A signer whose mandate is revoked or expired no longer counts for the leg, so a new signer can take its slot. A leg full of live signers rejects a new signer.
- Mandate spending caps (`maxAmount`) apply to claims only. JoinSplit amounts are private, so the vault cannot check them against a cap. JoinSplit spends are gated by the leg threshold of approvals for their exact outputs.
- An approver must check the exact transfer before approving.
- Generated PLONK verifiers emit unused-parameter compiler warnings. There is no behavior change.
- Production audit: after the `ws` override, there are no high or moderate findings. 15 low-severity advisories remain in the ethers v5 dependency chain.

## Testnet (`1983`) Deployment
Deployed 2026-11-28 (second redeploy) from [`contracts/script/DeployQIE.s.sol`](contracts/script/DeployQIE.s.sol) with the PLONK verifiers. Pass the vault and token below as `CHARTA_VAULT_ADDRESS` and `CHARTA_QUSDC_ADDRESS`. Transactions and live flow results: [`docs/handoffs/TESTNET-1983-REDEPLOY-2026-11-28-2.md`](docs/handoffs/TESTNET-1983-REDEPLOY-2026-11-28-2.md). Blockscout verification is pending: the explorer does not yet index this deployment's creation blocks.
- `MockQUSDC` (testnet only, 6 dec): `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e`
- `ConfidentialDealVault`: `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b`
- `DealClaimPlonkVerifier` `0xce76b666A5D823C4AA317fbe389Ed0959D585452`, behind `ZKDealVerifierAdapter` `0x1626Bf99Be5163864fFEB002ef856E0b7b39b9F6`
- `JoinSplitPlonkVerifier` `0x1e7e99e8c1baf6B3c826d2fCA9e7b0dAd09e31a7`, behind `JoinSplitVerifierAdapter` `0x0502947102a99Ce534410C9C46E4F9dc3AE2d654`

### Mainnet (`1990`)

Deployed 2026-11-28 with the official QUSDC (`0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`). All five contracts are verified on Blockscout. Record: [`docs/handoffs/MAINNET-1990-DEPLOY-2026-11-28.md`](docs/handoffs/MAINNET-1990-DEPLOY-2026-11-28.md). Live mainnet runs on 2026-11-29: a confidential transfer flow and an API deal settled end to end. Record: [`docs/handoffs/MAINNET-1990-E2E-2026-11-29.md`](docs/handoffs/MAINNET-1990-E2E-2026-11-29.md).
- `ConfidentialDealVault`: `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`
- `DealClaimPlonkVerifier` `0xc50fEcd59F93458C296103aE69c8Ef88737e2586`, behind `ZKDealVerifierAdapter` `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`
- `JoinSplitPlonkVerifier` `0x9DD950E5982E8baa0A09A212135C99eb6225e24D`, behind `JoinSplitVerifierAdapter` `0x0DF2bb94d8F079514c37a736D1b7AbE75D3Fc03C`
