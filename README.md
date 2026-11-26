# Charta — Zero-Leakage Multiparty Deal Settlement on QIE

**Confidential multiparty deal sheets on one shared transaction.**

Built for **QIE Hackathon 3.0 (Mainnet Edition)** — **Commerce & Real World** / **DeFi & Financial Infrastructure**.

Coordinate multi-party B2B deals on **one shared transaction** without leaking margins, unit prices, or unrelated legs to the wrong counterparty.

## Architecture
- **`contracts/` (Foundry, `solc 0.8.24`, `evm_version = "paris"`, no `PUSH0`):**
  - [`ConfidentialDealVault.sol`](contracts/src/ConfidentialDealVault.sol) — One-tx 6-decimal QUSDC deal funding, opaque note commitments & nullifiers, scoped `AuthorityMandate` (leg bitmask, spending cap, expiry, instant `revokeMandate`), optional per-leg `M-of-N` approvals, ERC-5564-style stealth claims (`claimToStealth`), internal note splits (`transferConfidentialNote`), and pluggable `IZKVerifier` (`claimWithZKProof`).
- **`api/` (Fastify + TypeScript + `node:sqlite`):**
  - Dual-factor auth (`x-api-key` + EIP-191 wallet signature + `x-auth-nonce` replay cache).
  - Scoped subtransaction views (`GET /api/deals/:id/view`) with role-based **field-level redaction**.
  - Non-custodial ECDH stealth address derivation (`src/crypto/stealth.ts`) & Merkle inclusion proofs (`src/crypto/merkle.ts`).
  - Scoped verifiable receipts (`GET /api/deals/:id/receipt`) in JSON and ISO 20022 `camt.054.001.08` XML.
  - Optional QIE Pass HMAC adapter & Mainnet QIEDEX `QIE -> QUSDC` swap quote adapter.
- **`ui/` (Vite + React + TypeScript):**
  - EIP-6963 (`me.qiewallet` / `window.qie`) QIE Wallet integration + 3-party scoped view inspector.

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
  --constructor-args "$(cast abi-encode 'constructor(address)' <MOCK_QUSDC_ADDR>)" --watch

# Deploy to QIE Mainnet (1990) with official QUSDC (0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5)
forge script script/DeployQIE.s.sol:DeployQIE \
  --rpc-url https://rpc1mainnet.qie.digital \
  --account qie-deployer --broadcast

# Verify on Blockscout (Mainnet)
forge verify-contract <VAULT_ADDR> src/ConfidentialDealVault.sol:ConfidentialDealVault \
  --chain-id 1990 --verifier blockscout --verifier-url https://mainnet.qie.digital/api/ \
  --constructor-args "$(cast abi-encode 'constructor(address)' 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5)" --watch
```

## Live Testnet (`1983`) Deployment (Blockscout Verified)
- **`MockQUSDC` (Testnet Only, 6 dec):** `0xc50fEcd59F93458C296103aE69c8Ef88737e2586`
- **`ConfidentialDealVault`:** `0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097`
- **`Groth16Verifier`:** `0x9DD950E5982E8baa0A09A212135C99eb6225e24D`
- **`ZKDealVerifierAdapter`:** `0x0DF2bb94d8F079514c37a736D1b7AbE75D3Fc03C`
