---
name: qie-v3-builder-environment
description: Verified QIE V3 (Mainnet 1990 / Testnet 1983) build, deployment, verification, QUSDC, QIE Wallet, QIE Pass, and Hackathon 3.0 environment specification. Use before writing, deploying, or testing any smart contract, backend adapter, or frontend integration on QIE.
---

# QIE V3 Builder Environment Skill

Grounded in [docs/research/qie-environment.md](docs/research/qie-environment.md) (Parallel `ultra` run `trun_1cf82a09d4234e289863ea49f31d8481`, Nov 26, 2026) and live RPC/Blockscout checks.

---

## 1. Networks & Live-Verified RPCs

| Setting | QIE Mainnet (Production / Hackathon Target) | QIE Testnet (Rehearsal Only) |
|---|---|---|
| **EVM Chain ID** | `1990` (`0x7c6`) | `1983` (`0x7bf`) |
| **Cosmos Chain ID** | `qie_1990-1` (do not use for EVM RPC) | — |
| **Native Currency** | `QIE` (18 decimals; older docs say `QIEV3`) | `QIE` (18 decimals) |
| **Verified Working HTTP RPC** | `https://rpc1mainnet.qie.digital/` *(verified block 12186597)* | `https://rpc4testnet.qie.digital/` *(verified block 9985514; `rpc1testnet` timed out on Nov 26)* |
| **Fallback HTTP RPCs** | `rpc2mainnet`..`rpc5mainnet.qie.digital` | `rpc2testnet`, `rpc3testnet`, `rpc5testnet`, `rpc6testnet.qie.digital` |
| **Public WebSocket (`wss://`)** | **Not publicly confirmed** — use HTTP polling | **Not publicly confirmed** — use HTTP polling |
| **Explorer & Blockscout API** | `https://mainnet.qie.digital` (`/api/`) | `https://testnet.qie.digital` (`/api/`) |
| **Observed EIP-1559 Base Fee** | `1000000000` wei (`1 gwei`) | `7` wei |
| **Observed Block Time** | ~3.6s (Blockscout stats) | ~4.3s (Blockscout stats) |

### Hard Rules for Fees & RPCs
- **Always use EIP-1559 Type-2** dynamic fee estimation; **never** hardcode testnet gas prices (`7`–`8` wei) into mainnet scripts (`1+ gwei`).
- **Configure RPC failover** in scripts/backend (`rpc1` -> `rpc2`..`rpc5` on mainnet; `rpc4` -> `rpc2`/`rpc3`/`rpc5` on testnet).
- **Faucet (Testnet 1983 only):** `https://www.qie.digital/faucet` (2 test QIE per wallet per 24h).

---

## 2. Foundry & Compiler Baseline (Anti-PUSH0 Rule)

QIE V3 can revert with invalid-opcode errors on `PUSH0` (Shanghai+) if compiled with newer EVM targets. **Pin `paris` and `solc 0.8.24`**:

```toml
# contracts/foundry.toml
[profile.default]
src = "src"
out = "out"
libs = ["lib"]
solc_version = "0.8.24"
evm_version = "paris"
optimizer = true
optimizer_runs = 200

[rpc_endpoints]
qie_mainnet = "https://rpc1mainnet.qie.digital"
qie_testnet = "https://rpc4testnet.qie.digital"
```

### Verification Commands (Blockscout)
```bash
# Testnet (1983)
forge verify-contract "$CONTRACT" src/Contract.sol:Contract \
  --chain-id 1983 \
  --verifier blockscout \
  --verifier-url "https://testnet.qie.digital/api/" \
  --constructor-args "$(cast abi-encode 'constructor(address)' "$ARG1")" \
  --watch

# Mainnet (1990)
forge verify-contract "$CONTRACT" src/Contract.sol:Contract \
  --chain-id 1990 \
  --verifier blockscout \
  --verifier-url "https://mainnet.qie.digital/api/" \
  --constructor-args "$(cast abi-encode 'constructor(address)' "$ARG1")" \
  --watch
```
*(No real Blockscout API key is required; if using Hardhat 2, use `"verifyContract"` as a placeholder.)*

---

## 3. QUSDC Token Contract (Mainnet 1990)

- **Address:** `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` (Mainnet `1990` only)
- **Decimals:** **`6`** (`1 QUSDC = 1_000_000` base units — **never** scale by `1e18`)
- **Standard & Roles:** `ERC20` + OpenZeppelin `AccessControl` (`VAULT_ROLE` controls `mint`/`burn`, `DEFAULT_ADMIN_ROLE` exists)
- **Missing Methods:** **No EIP-2612 `permit`**, no `pause`, no `blacklist` in verified source. Always use standard `approve` + `transferFrom` (or `SafeERC20` with `approve`).
- **Testnet Rule:** **No official QUSDC exists on Testnet `1983`.** Deploy a clearly labeled `MockQUSDC` (6 decimals) for testnet rehearsal; never represent it as official QUSDC or assume `0x3F43...5DA5` has code on `1983`.
- **Custody / Reserve Note:** Disclosed as Ethereum-bridged USDC (not Circle-native); treat bridge/admin role risk as an explicit trust assumption.

---

## 4. QIE Wallet (Frontend EIP-1193 / EIP-6963)

- **Provider Discovery:** Prefer **EIP-6963** with `rdns: "me.qiewallet"`, falling back to `window.qie`. Do **not** rely on `window.ethereum` or `isMetaMask` (QIE Wallet sets `isMetaMask = true` and can collide with other wallets).
- **Serving Requirement:** Only injects on `https://` or `http://localhost` (never `file://`).
- **Events & Disconnection:**
  - QIE Wallet **never emits `disconnect`**. Handle `accountsChanged([])` as disconnected.
  - On `chainChanged`, re-instantiate `BrowserProvider` and all `Contract` instances.
- **Testnet `4902` Quirk:** Switching to `0x7bf` (`1983`) returns error `4902` if the user has not enabled the **Testnet toggle** inside QIE Wallet. `wallet_addEthereumChain` will **not** override it—display instructions to enable the toggle instead of retrying.
- **Signing:** Use `eth_signTypedData_v4` (EIP-712) or `personal_sign` with domain-bound challenges, nonces, and expiry.

---

## 5. QIE Pass / QIE ID & Ecosystem APIs

| Service | Base URL / Endpoint | Auth & Constraints |
|---|---|---|
| **QIE Pass (Partner KYC/Claims)** | `https://did-stapi.qie.digital/api/v1` | Server-side **HMAC-SHA256**: `sign(publicKey + timestampMs)` in `X-Public-Key`, `X-Signature`, `X-Timestamp` (5-min window). Send **either** `identifier` (`0x...`, `@user`, `name.qie`) **or** `partnerUserRef`, never both. Do not assume an undocumented on-chain ZK verifier. |
| **QIE Wallet MCP (Read-only)** | `https://mcp.qie.digital/mcp` | Streamable HTTP, no OAuth. 6 read-only tools (`qie_get_balances`, `qie_resolve_name`, `qie_reverse_lookup`, `qie_get_tx_status`, `qie_list_tokens`, `qie_get_network_info`). No signing/broadcasting. |
| **ISO 20022 Gateway** | `https://api.iso.qie.digital` | `X-Api-Key` on protected routes. Root reports `mainnet: 1990`, OpenAPI says Phase 1 testnet-only, and request bodies are incomplete in public OpenAPI—use as optional export/adapter until partner-confirmed. |
| **QIEDEX Swap API** | `https://api.dex.qie.digital` | Read/quote/unsigned-tx only (`120 req/min/IP`, `60 req/min/IP` on `/quote` & `/swap`, `429` + `Retry-After`). |

---

## 5a. Charta Deal Integration Rules

- **DealId and salt:** `dealId = computeDealId(originator, dealSalt)`, which is `bytes32(uint256(keccak256(abi.encode(creator, salt))) >> 3)`. The vault reverts with `InvalidDealId` otherwise. The Business API returns `dealSalt` and `dealIdBytes32`; pass both to `createAndFundDeal`. Do not use `keccak256(dealIdString)`.
- **Request signing:** EIP-191 over a readable message (`Charta API request`, wallet, `METHOD pathWithQuery`, time, nonce, body SHA-256; see the API docs). The older `QIE-DEAL-API:...` format is still accepted. The body hash covers the exact bytes sent.
- **ZK proofs:** PLONK only, via snarkjs `plonk.fullProve`. The proof is `abi.encode(uint256[24])` (768 bytes). Groth16 is removed.
- **Vault wiring:** the verifier adapters are constructor arguments `(token, zkDealVerifier, joinSplitVerifier)`. There are no `setZKVerifier` or `setJoinSplitVerifier` setters.
- **Testnet addresses:** these change on each redeploy. Pass the current ones as `CHARTA_VAULT_ADDRESS` and `CHARTA_QUSDC_ADDRESS`. Do not reuse addresses from older scripts.

---

## 6. QIE Hackathon 3.0 Submission & Anti-Abuse Gates

- **Deadline:** **23:59 CET, Nov 30, 2026** (Mainnet `1990` deployment mandatory; testnet-only submissions are ineligible despite stale quickstart text).
- **Required Artifacts:** Public GitHub repo (no keys/secrets), live demo URL, verified Mainnet contract address (`mainnet.qie.digital`), selected track, and documentation.
- **Disqualification Triggers:** Forked/recycled code, copied projects, simple clones, AI-generated projects with minimal developer effort, or no working demo.
- **Payout Model:** 50% on Dec 10, 2026; 50% after 3 traction milestones within 90 days (real wallet growth, tx volume, recurring users, revenue—no wash trading).
