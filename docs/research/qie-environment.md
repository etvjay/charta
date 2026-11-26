# QIE V3 Build and Mainnet Deployment Specification

## Executive Summary

- **Configure The Correct Networks**: QIE Mainnet is **1990 / 0x7c6**; Testnet is **1983 / 0x7bf**. Both use an 18-decimal native currency -> keep RPCs, deployments and token addresses strictly network-specific. [18]
- **Use Dynamic EIP-1559 Fees**: Both explorers show accepted **type-2 transactions**. November 26 block snapshots show a mainnet base fee of **1 gwei**, versus **7 wei** on testnet -> never copy testnet fee constants into mainnet deployments. [61][63][41][48]
- **Pin A Conservative EVM Target**: The QIE team's deployment walkthrough uses Solidity **0.8.24**, optimizer **200**, and **Paris**, explicitly addressing PUSH0/invalid-opcode failures -> use that baseline unless you validate newer opcodes. [23]
- **Treat QUSDC As Bridged And Role-Controlled**: The specified contract has **6 decimals** and ERC-20 plus AccessControl source. Current reserve disclosures describe Ethereum-bridged USDC, not Circle-native issuance -> account for bridge and privileged-role risk separately from token-interface compatibility. [13][43]
- **Separate Credentials From Wallet Automation**: QIE Pass documents HMAC-authenticated partner APIs; QIE Wallet MCP exposes **6 read-only tools**, without keys, signing or broadcasting -> keep partner secrets on your backend and transaction approval in a wallet. [24][21]
- **Do Not Confuse API Quotas With RPC Quotas**: QIEDEX documents default limits of **120 requests/minute/IP**, with a second **60 requests/minute/IP** bucket for swap endpoints -> throttle those services independently. No numeric public-QIE-RPC quota is confirmed in the published network material. [35][6]
- **Resolve The ISO Network Mismatch**: The gateway root reports mainnet **1990**, but its OpenAPI text says Phase 1 is testnet-only; request schemas are incomplete -> confirm the integration profile before moving funds. [9][33]
- **Ship Mainnet, Not Just A Testnet Demo**: The main hackathon pages say **23:59 CET, November 30, 2026**, and require repository, live demo, contract address and track. The terms banner instead ends the build window on December 10 -> plan around the earlier deadline and obtain clarification. [22][17]

## 1. Network Configuration, Fees And Gas Limits

### Confirmed HTTP configuration

| Setting | QIE Mainnet | QIE Testnet |
|---|---|---|
| EVM chain ID | **1990**, hex **0x7c6** | **1983**, hex **0x7bf** |
| Native currency | QIE, **18 decimals** | QIE, **18 decimals** |
| Primary HTTP RPC | `https://rpc1mainnet.qie.digital` | `https://rpc1testnet.qie.digital` |
| Additional documented RPCs | `https://rpc2mainnet.qie.digital`, `https://rpc3mainnet.qie.digital`, `https://rpc4mainnet.qie.digital`, `https://rpc5mainnet.qie.digital` | `https://rpc2testnet.qie.digital`, `https://rpc3testnet.qie.digital`, `https://rpc4testnet.qie.digital`, `https://rpc5testnet.qie.digital`, `https://rpc6testnet.qie.digital` |
| Explorer | `https://mainnet.qie.digital` | `https://testnet.qie.digital` |
| Confirmed public WebSocket URL | **Not publicly confirmed** | **Not publicly confirmed** |

The network documentation supplies these RPC lists and recommends switching endpoints when one is unavailable. The developer hub currently selects `rpc4testnet`, whereas the network guide recommends `rpc1testnet`; both are documented choices. Older network instructions label the mainnet symbol `QIEV3`, while the developer hub and wallet configuration use `QIE`. [6][18]

QIE's source describes a Cosmos SDK/CometBFT implementation with EVM compatibility. Its Cosmos chain identifier, **`qie_1990-1`**, is distinct from the EVM chain ID. The chain registry separately lists Tendermint RPC, Cosmos REST and EVM JSON-RPC endpoints; use the last category for ethers, Hardhat and Foundry. [36][62]

### EIP-1559 is operational, not merely advertised

| Observed field | Mainnet snapshot | Testnet snapshot |
|---|---|---|
| Block timestamp | November 26, 2026, 13:04:22 UTC | November 26, 2026, 13:05:26 UTC |
| Block height | 12186659 | 9985572 |
| `base_fee_per_gas` | **1000000000 wei** | **7 wei** |
| Block `gas_limit` | **4294967295** | **4294967295** |
| Accepted transaction envelope observed separately | Type **2** | Type **2** |

These are block-level observations, not immutable protocol constants or per-transaction allowances. Both networks' Safe configurations also advertise `EIP1559`; legacy type-0 acceptance is **not conclusively established** by the collected public material, so legacy-only configuration is not the recommended default. [41][48][61][63][47][46]

The FAQ states that the **base fee is burned**, with burned amount equal to `baseFee * gasUsed`; it does not substantiate an "80% of every transaction fee" rule. A current mainnet transaction example reports an effective gas price of **1.125 gwei** with a **0.125 gwei** priority-fee cap. Those values illustrate the fee market, not a permanent price schedule. [15][61]

**Operational implication:** estimate each transaction, query current fees, and impose application spending caps. A separate maximum transaction gas limit, complete activated-fork matrix, public RPC request quota, archive-retention policy and log-query limits are not publicly confirmed here. NOWNodes advertises authenticated WSS access, but its QIE page does not supply a public endpoint template; do not invent a `wss://` URL by changing the HTTP scheme. [6][34]


## 2. Foundry, Hardhat And Explorer Verification

### A reproducible compatibility baseline

The QIE team's testnet walkthrough is the most concrete deployment case: it reports testing with **Forge 1.8.5**, successfully deploys and verifies a greeter, and recommends **Paris** when deployment fails with PUSH0/invalid-opcode errors. Its observed deployment consumes **354264 gas at 8 wei/gas**, underscoring how misleading testnet costs would be as a mainnet budget. [23]

Use the following adapted baseline; replace the example contract path and constructor arguments with your own:

```toml
# foundry.toml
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
qie_testnet = "https://rpc2testnet.qie.digital"
```

The compiler, EVM target, optimizer settings and testnet endpoint match that walkthrough. [23]

```bash
# Use a dedicated encrypted development account.
cast wallet import qie-dev --interactive

export RPC=https://rpc2testnet.qie.digital
export CHAIN=1983
export EXPLORER=https://testnet.qie.digital

cast chain-id --rpc-url "$RPC"
cast block latest --json --rpc-url "$RPC"
cast gas-price --rpc-url "$RPC"

forge create src/Greeter.sol:Greeter \
  --rpc-url "$RPC" --chain-id "$CHAIN" \
  --account qie-dev --broadcast \
  --constructor-args "Hello QIE"

forge verify-contract "$CONTRACT" src/Greeter.sol:Greeter \
  --chain-id "$CHAIN" --verifier blockscout \
  --verifier-url "$EXPLORER/api/" \
  --constructor-args "$(cast abi-encode 'constructor(string)' 'Hello QIE')" \
  --watch
```

For mainnet, change the three environment values to the mainnet RPC, **1990**, and mainnet explorer. The published testnet verification example expressly uses **Blockscout**, `/api/`, and **no actual API key**. The mainnet explorer independently exposes an Etherscan-style ABI API and active verification configuration. [23][42][51]

### Hardhat configuration template

This is **Hardhat 2-style** configuration using `hardhat-ethers` and `hardhat-verify`, not a Hardhat 3 configuration file. The compiler settings deliberately follow the more conservative Foundry walkthrough rather than relying on a compiler's latest default EVM target. The older QIE Hardhat example uses Solidity 0.8.20 and ethers-v5-style `.deployed()`/`.address`; do not mix those calls with an ethers-v6 deployment script. [56][23]

```javascript
// hardhat.config.cjs
require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-verify");

const accounts = process.env.QIE_DEPLOYER_KEY
  ? [process.env.QIE_DEPLOYER_KEY] : [];

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "paris",
      optimizer: { enabled: true, runs: 200 }
    }
  },
  networks: {
    qieMainnet: {
      url: "https://rpc1mainnet.qie.digital",
      chainId: 1990, accounts
    },
    qieTestnet: {
      url: "https://rpc2testnet.qie.digital",
      chainId: 1983, accounts
    }
  },
  etherscan: {
    apiKey: { qieMainnet: "verifyContract", qieTestnet: "verifyContract" },
    customChains: [
      {
        network: "qieMainnet", chainId: 1990,
        urls: {
          apiURL: "https://mainnet.qie.digital/api/",
          browserURL: "https://mainnet.qie.digital"
        }
      },
      {
        network: "qieTestnet", chainId: 1983,
        urls: {
          apiURL: "https://testnet.qie.digital/api/",
          browserURL: "https://testnet.qie.digital"
        }
      }
    ]
  }
};
```

The `verifyContract` string is a client-configuration placeholder, not a secret or an issued QIE credential. QIE's guide uses that placeholder for testnet. Mainnet verification submission has not been separately demonstrated by that testnet walkthrough; its public verification backend is available. [23][51]

```bash
npx hardhat run scripts/deploy.js --network qieTestnet
npx hardhat verify --network qieTestnet "$CONTRACT" "Hello QIE"
```

### Explorer API surfaces

| Purpose | Mainnet | Testnet |
|---|---|---|
| Blockscout/Etherscan-compatible base | `https://mainnet.qie.digital/api/` | `https://testnet.qie.digital/api/` |
| Verification capabilities | `/api/v2/smart-contracts/verification/config` | Same path |
| Contract metadata/source | `/api/v2/smart-contracts/{address}` | Do not assume identical availability without checking |
| Etherscan-style ABI read | `/api?module=contract&action=getabi&address={address}` | Not independently exercised here |

Mainnet's ABI read and contract metadata endpoints are evidenced by QUSDC; both verification-capability endpoints advertise Solidity `standard-input`, `multi-part` and `flattened-code`. The verifier's ability to compile Shanghai/Cancun targets does **not** prove that those opcodes are activated on the chain. [42][43][51][50]

**Deployment decision:** preserve compiler version, optimizer settings, EVM target, sources and constructor encoding exactly. Use the documented Forge transport or explorer UI rather than inventing verification POST fields; a QIE-specific exhaustive POST schema and mainnet verification quota are not publicly confirmed. [23]


## 3. QUSDC: Six Decimals, ERC-20 And Bridge Risk

**Mainnet contract:** `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, on chain **1990**. Both QIE's token page and the explorer report **6 decimals**, and the verified source explicitly overrides `decimals()` to return `6`. Thus application examples should encode 1 QUSDC as `1000000` raw units, not as an 18-decimal native-coin amount. [13][37][43]

| Property | Confirmed specification | Integration consequence |
|---|---|---|
| Contract inheritance | `ERC20, AccessControl` | Standard token operations plus privileged roles |
| ERC-20 reads/writes | `totalSupply`, `balanceOf`, `transfer`, `allowance`, `approve`, `transferFrom`; metadata functions | Standard ERC-20 ABI is appropriate |
| Standard events | `Transfer`, `Approval` | Index these for token activity |
| Mint/burn controls | `mint(address,uint256)` and `burn(address,uint256)` require `VAULT_ROLE` | Supply changes depend on authorized role holders |
| Administration | Constructor grants `DEFAULT_ADMIN_ROLE` to deployer; role-management functions exist | Administrative trust remains relevant |
| Permit/pause/blacklist | No such functionality appears in the supplied QUSDC source | Do not assume EIP-2612 permit or USDC-specific control methods |

These properties come from the deployed contract's ABI and verified source, rather than from the token's name or dollar branding. ERC-20 compatibility does not imply equivalence to Circle's USDC implementation. [42][43]

### Case: reserve disclosures conflict with older stablecoin documentation

The main QIE token page and current reserves page describe QUSDC as **USDC bridged to QIE, backed 1:1 by USDC held in an Ethereum bridge**, explicitly stating that it is **not Circle-issued and not native USDC**. The reserves page also states that no off-chain reserve attestation is shown there. [13][16]

By contrast, the stablecoin documentation says QUSDC is issued directly on QIE, is not bridged or wrapped, and describes no privileged discretionary issuance. That conflicts with the current bridge description and must be read alongside the deployed token's admin-managed mint/burn roles. The token contract alone does not establish whether bridge-level controls adequately constrain those roles. [19][43]

**Integration decision:** use the six-decimal ERC-20 interface, but assess custody, bridge authorization and redemption separately. Specific reserve/vault addresses, a redemption SLA and an official **testnet QUSDC address or faucet are not publicly confirmed** in the identified materials. For testnet, deploy a clearly labeled six-decimal mock; never represent it as official QUSDC or assume the mainnet address has code on chain 1983.


## 4. QIE Wallet Provider Methods And Integration Failures

QIE Wallet documents an **EIP-1193 injected provider**. Prefer **EIP-6963** discovery with `rdns: "me.qiewallet"`, or use `window.qie` after detecting that it exists. `window.ethereum` can belong to another wallet, and QIE Wallet itself reports `isMetaMask = true`, so that flag cannot identify it reliably. Injection is documented for HTTPS and localhost, not `file://` pages. [25]

| Capability | Documented interface | Important behavior |
|---|---|---|
| Connect | `request({method:"eth_requestAccounts"})` | Approval popup; rejection code **4001** |
| Silent account check | `eth_accounts` | Returns an array, possibly empty |
| Chain inspection | `eth_chainId`; `net_version` | Hex string versus decimal string; compare numerically |
| Network switching | `wallet_switchEthereumChain`, `params:[{chainId:"0x7c6"}]` | Unknown/unavailable chain can produce **4902** |
| Add a chain | `wallet_addEthereumChain` | Does not override the wallet's hidden-testnet setting |
| Token/permission management | `wallet_watchAsset`, `wallet_requestPermissions`, `wallet_revokePermissions` | Token addition and site permission UI |
| Transactions and contract calls | ethers `BrowserProvider`, then signer `sendTransaction` or connected `Contract` | Wallet approval; await transaction receipt |
| Message/typed signing | `personal_sign`, `eth_signTypedData_v4`; ethers `signMessage`, `signTypedData` | Preferred signing methods; verify server-side |
| Older signing interfaces | `eth_sign`, `eth_signTypedData`, `eth_signTypedData_v3` | Documented, but not the preferred login path |

The guide documents these methods and ethers wrappers. It recommends nonce/timestamp protection for login messages and server-side signature verification. Exact raw parameter ordering for every legacy signing variant is not specified in the cited integration guide. [25]

### Case: an apparent missing-chain error is actually a wallet setting

A dApp switching to **1983** can receive `4902` even though QIE Testnet is a known network. The guide explains that testnet is hidden until the user enables the wallet's **testnet toggle**; calling `wallet_addEthereumChain` does not fix that state. The useful UI response is therefore an instruction to enable testnet, not an endless add-chain retry. [25]

The event model also needs explicit handling. `accountsChanged([])` means the site is disconnected; `chainChanged` should reinitialize chain-dependent providers and contracts, with reload recommended in the guide. The wallet emits `connect`, but the documentation says it **never emits `disconnect`**. A dApp relying only on that event can retain stale account state. [25]

**Implementation decision:** discover the correct provider, verify chain ID before every write workflow, handle empty accounts, and rebuild token/contract bindings after a chain switch. For login, use a server-issued challenge containing domain, intended action, nonce and expiration rather than asking users to sign an ambiguous reusable message.


## 5. QIE ID, QIE Pass And Read-Only MCP

### Naming is not the partner credential API

`id.qie.digital` provides QIE ID, including human-readable `.qie` names. QIE describes it as an **application on the chain**, not a feature built into the chain itself. Its public verification page is a web application, not a documented machine verification API. [10][30]

QIE Pass has the concrete partner integration specification at `https://qiepass.qie.digital/integration-docs`. Its documented **sandbox base** is `https://did-stapi.qie.digital/api/v1`, API version **1.0.0**. A separate production base is **not publicly confirmed** in that guide. [24]

| Method | Path, including `/api/v1` | Purpose |
|---|---|---|
| POST | `/api/v1/partners/verification-requests` | Request user consent for selected claims |
| GET | `/api/v1/partners/verification-requests/available-claims` | Discover supported claim names |
| GET | `/api/v1/partners/verification-requests/{requestId}` | Poll request state |
| POST | `/api/v1/vc/partner/claim-and-verify` | Retrieve/verify approved claims |

These are origin-relative paths; do not append `/api/v1` twice when using the documented base. The endpoint list does not provide a complete claim-and-verify request/response schema. [24]

### HMAC and consent flow

The documented authentication recipe is:

```javascript
const timestamp = String(Date.now()); // Unix milliseconds
const signature = createHmac("sha256", apiSecret)
  .update(publicKey + timestamp)
  .digest("hex");

const headers = {
  "X-Public-Key": publicKey,
  "X-Signature": signature,
  "X-Timestamp": timestamp,
  "Content-Type": "application/json"
};
```

The timestamp must be within **5 minutes** of server time, and signatures should be regenerated per request. The documented message binds `publicKey + timestamp`, not method, path or body; no additional nonce scheme is specified. Keep the secret server-side. [24]

A wallet-based request can be:

```json
{"identifier":"name.qie","requestedClaims":["age_over_18","citizenship"]}
```

Send **either `identifier` or `partnerUserRef`, never both**. `identifier` supports a wallet address, `@` QIE Pass ID or `.qie` name; `partnerUserRef` starts a hosted web onboarding flow. The guide requires supporting the wallet flow alongside the web flow to avoid duplicate-KYC rejection. [24]

In the documented case, an already verified user enters `pending_consent` and approves in QIE Wallet; an unverified user first enters `pending_kyc`. Poll until `consent_given`, `consent_rejected`, `expired` or `failed`, and claim approved data within **24 hours**. Wallet requests typically expire after **1 hour**, versus **24 hours** for web requests. [24]

The guide describes selective disclosure, ECDSA credentials and possible zero-knowledge verification. It does **not** publish a proof format, circuit, verification key, on-chain verifier address or separate ZK-verification endpoint. Integrate the documented consent API; do not treat the presence of an ECDSA signature as evidence of a particular ZK construction. [24]

### MCP is a separate, anonymous read service

Use **`https://mcp.qie.digital/mcp`**, Streamable HTTP, with no OAuth. It has no wallet keys and neither signs nor broadcasts. [21]

| Tool | Inputs beyond optional `network` |
|---|---|
| `qie_get_balances` | `address`; `include_tokens`, default `true` |
| `qie_resolve_name` | `name` |
| `qie_reverse_lookup` | `address` |
| `qie_get_tx_status` | `txHash` |
| `qie_list_tokens` | Optional `query`; `limit` **1-50**, default **20** |
| `qie_get_network_info` | None |

`network` is `mainnet` or `testnet`, defaulting to mainnet; arbitrary RPCs and chain IDs are rejected. Testnet name resolution returns unresolved, and missing names/addresses are not guessed. **Decision:** MCP is suitable for assistant-readable balances, identity resolution and transaction status, not unattended fund movement. [21]


## 6. ISO 20022 Gateway And QIEDEX Swap API

### ISO gateway: useful routes, incomplete integration schema

The gateway is `https://api.iso.qie.digital`; its OpenAPI description is at `/openapi.json`. It describes **pain.001 input**, unsigned QIE/QUSDC transactions, settlement records and a **camt.054-style** report. It expressly does not claim ISO certification, bank acceptance or SWIFT membership. [33]

| Method | Route | Documented meaning |
|---|---|---|
| GET | `/health` | Health |
| GET | `/v1/network` | Network profile |
| POST | `/v1/pain.001/parse` | Validate/preview input |
| POST | `/v1/pain.001/prepare` | Prepare unsigned transactions and settlement records |
| GET | `/v1/instructions/{id}` | Instruction lookup |
| GET | `/v1/instructions/{id}/settlement` | Settlement record |
| GET | `/v1/instructions/{id}/report` | Report under caller profile |
| POST | `/v1/instructions/{id}/broadcast` | **Attach a transaction hash**, not a documented server-signing operation |
| POST | `/v1/instructions/{id}/institution-confirm` | Partner-only institutional confirmation |
| GET | `/v1/transactions/{txHash}` | Linked payment view or plain chain record |

Protected routes use **`X-Api-Key`**, not the QIE Pass HMAC scheme. Prepare advertises `201 Prepared` and `200 Idempotent replay`, but the public OpenAPI supplies no request body, idempotency-header name or full response schemas for the critical preparation and confirmation operations. Exact XML namespace/version, supported payment profile and key provisioning also need partner clarification. [33]

The gateway is a concrete documentation-divergence case: the service root reports version **0.2.0**, network `mainnet`, chain **1990** and `mainnetEnabled:true`; the OpenAPI description says **Phase 1 is testnet-only**. Do not infer production settlement support from either statement alone. Confirm `/v1/network` and the partner profile before preparing real payments. [9][33]

### QIEDEX: quotes and transaction construction, not custody

`https://api.dex.qie.digital/openapi.json` describes a Uniswap V2-style AMM API on **1990**. The advertised contracts are factory **`0x8E23128a5511223bE6c0d64106e2D4508C08398C`** and router **`0x08cd2e72e156D8563B4351eb4065C262A9f553Ef`**. [35]

| GET route | Inputs and output |
|---|---|
| `/quote` | `tokenIn`, `tokenOut`, exactly one amount field; live-reserve/router-checked quote |
| `/swap` | Same, plus required `recipient`; unsigned router `tx` and optional approval information |
| `/swap/tokens` | Routable tokens with status, price and liquidity |
| `/swap/sources` | Enabled sources, maximum hops and warning policy |

The four alternative amount fields are `amountIn`, `amountOut` in **raw integer units**, or `amountInDecimal`, `amountOutDecimal` in human units. Native QIE accepts `QIE` or **`0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`**. Slippage defaults to **50 bps**, maximum **5000 bps**; deadline defaults to **1200 seconds**, accepting Unix seconds or a relative value below `1e9`. [35]

Supplying `from` enables allowance, balance and simulation checks. `simulate` uses `eth_call` and gas estimation without changing state. Approval mode defaults to `exact`, with `max` optional. The response's `approval` can be null; otherwise it includes `needed`, `token`, `spender`, `amount`, `currentAllowance` and optional approval `tx`. Without `from`, `needed` can be null. [35]

The API never signs, holds keys or sends transactions. Its documented safeguards include explicit `acceptHighImpact` above **10%** price impact and verified-only intermediate tokens unless `allowUnverifiedHops=true`; fee-on-transfer support is **exact-input only**. The DEX documentation separately describes a **0.3%** liquidity-provider trading commission. [35][12]

**Integration decision:** obtain the quote, inspect chain/router/recipient/value/calldata, submit any required approval through the user's wallet, then submit the unsigned swap. Treat simulation as a preflight check, not a guarantee that reserves and execution conditions remain unchanged.


## 7. Oracle Interfaces And Safe Custody Configuration

### Published oracle addresses need ABI and network checks

The official registry calls the following contracts reference points on QIE Layer 1. It does not clearly identify a separate testnet set, per-feed decimals or heartbeat. [60]

| Asset | Published oracle contract |
|---|---|
| BTC | `0x9E596d809a20A272c788726f592c0d1629755440` |
| ETH | `0x4bb7012Fbc79fE4Ae9B664228977b442b385500d` |
| XRP | `0x804582B1f8Fea73919e7c737115009f668f97528` |
| SOL | `0xe86999c8e6C8eeF71bebd35286bCa674E0AD7b21` |
| QIE | `0x3Bc617cF3A4Bb77003e4c556B87b13D556903D17` |
| XAUt | `0x9aD0199a67588ee293187d26bA1BE61cb07A214c` |
| BNB | `0x775A56117Fdb8b31877E75Ceeb68C96765b031e6` |

These are the registry's asset labels, not a confirmed promise that every feed has the same denomination or scaling. It lists no USDC/QUSDC feed. [60]

QIE's integration guide recommends the Chainlink **AggregatorV3** interface, including `latestRoundData()` and `getRoundData()`. Query examples expose `roundId`, `answer`, `startedAt`, `updatedAt` and `answeredInRound`; one example assumes 8 decimals, while another reads `decimals()` dynamically. [29][59]

However, a separate getting-started example calls **`getPrice(string)`** against the published BTC address and uses the older `https://rpc.qiechain.io` URL. That is an ABI/documentation conflict, not grounds to assume both interfaces work on every listed contract. For the BTC feed case, inspect deployed bytecode/verified ABI on the intended network before deciding between `getPrice("BTC")` and AggregatorV3 calls. [57]

**Oracle decision:** read actual decimals, reject invalid/nonpositive values, and enforce an application-specific freshness window using timestamps where available. The documentation itself advises rejecting stale or zero data, but supplies no universal heartbeat or deviation threshold. [29][59]

### Safe exists, but the deployment trust boundary matters

`https://safe.qie.digital` presents a Safe-derived application and explicitly warns **"This is an unofficial distribution of the app"**. Its public chain configurations support **1990** and **1983**, advertise `EIP1271`, `EIP1559` and `SAFE_TX_GAS_OPTIONAL`, and recommend master-copy version **1.4.1** for mainnet. [26][47][46]

The operational configuration is available at `/cgw/v1/chains/1990` and `/cgw/v1/chains/1983`. These responses expose transaction-service values **`http://nginx:8000/txs-mainnet`** and **`http://nginx:8000/txs`**. Those are internal service addresses, not usable public SDK URLs. The configuration also sets `l2:true` while describing QIE as Layer 1; do not interpret that application flag as proof that QIE is an Ethereum rollup. [47][46]

**Custody decision:** treat the UI as a QIE deployment, not an endorsement by Safe's canonical hosted service. Exact singleton, proxy-factory, MultiSend and fallback-handler addresses, plus a public transaction-service base, are **not publicly confirmed** by these configuration responses. Verify them before treasury use; do not copy another chain's deterministic addresses merely because the interface looks familiar. [47][46]


## 8. Operational Limits And Hackathon Submission Requirements

### Keep each service's limits separate

| Service | Confirmed limit or gap | Recommended handling |
|---|---|---|
| Public QIE HTTP RPC | No published numeric request quota in the cited network guide | Backoff, cache reads, paginate logs and fail over |
| QIE testnet faucet | **2 test QIE**; one claim per wallet and network per **24 hours** | Fund dedicated development accounts in advance |
| Faucet IP restriction | Not publicly specified | Do not assume unlimited IP-based access |
| QIEDEX API | Default **120 requests/minute/IP** | Cache token/pool reads |
| QIEDEX `/quote`, `/swap` | Additional default **60 requests/minute/IP** bucket | Debounce quote refreshes |
| QIEDEX throttling response | `429`, with `Retry-After` | Honor the header and back off |
| ISO, Pass and MCP quotas | Numeric limits not publicly confirmed in their cited specifications | Obtain partner limits; bound polling/concurrency |

The faucet is explicitly for chain **1983**, and test coins have no value. Its quota must not be confused with mainnet gas funding. The DEX limits are API defaults, not promises about the underlying RPC capacity. [5][35]

### Mainnet submission is mandatory despite stale quickstart text

The hackathon's main page requires a project deployed to **QIE Mainnet**, with a **GitHub repository, live demo URL, deployed contract address and selected track**, submitted through the signed-in form at `https://hackathon.qie.digital`. The published window runs from **August 1, 2026** to **23:59 CET, November 30, 2026**. [22]

The schedule lists development through November 30, demos December 1-5, and winners December 10. However, the terms banner says the build window ends December 10. More importantly for builders, the quickstart still points to adding testnet and verifying on `testnet.qie.digital`, even though the eligibility language says mainnet-only. [22][17]

The practical outcome is straightforward: use testnet for rehearsal, but submit the **1990 deployment and its mainnet explorer evidence**. Treat November 30 as the operational deadline unless organizers explicitly confirm otherwise. The stale testnet quickstart does not establish that a testnet-only project qualifies.

### Originality, eligibility and anti-abuse

| Requirement | Published rule |
|---|---|
| Participant eligibility | At least **18**, valid QIE wallet, not a current QIE/affiliate employee, comply with local law |
| Submission count | **One submission per team** |
| Reused work | Forked/recycled prior-hackathon or existing-project code, copied projects and simple clones are prohibited |
| AI contribution | AI-generated projects with **minimal developer contribution or effort** are prohibited; this is not a blanket statement banning every AI tool |
| Functionality | A functional demonstration/deployment is required |
| Manipulation | Multiple/fake accounts or submissions, judging manipulation, plagiarism and security abuse are prohibited |
| Consequence | Main page states immediate disqualification with no appeals for listed violations |

These rules come from the hackathon page and terms, not from another ecosystem's hackathon policy. [17][22]

The page says the remaining **50%** of a prize depends on **3 traction milestones in 90 days**, mentioning wallet growth, transaction volume, recurring users, merchants, monthly usage and revenue. It does **not** publish numeric minimum users/transactions or a detailed Sybil/wash-volume scoring formula. [22]

**Submission decision:** deliver an original working mainnet product with reproducible setup, verified-source evidence and honest traction records. Do not manufacture account counts or assume transaction spam satisfies the milestone requirement.


## Synthesis

The environment is most mature where the interfaces are directly inspectable: EVM deployments, QUSDC's ERC-20 ABI and QIEDEX transaction construction. Its greater risks are at **cross-system boundaries**: testnet versus mainnet fees, credentials versus cryptographic-proof claims, token balances versus bridge backing, and a familiar Safe interface versus verified custody infrastructure. [43][35][24][47]

| Component | Mechanism and scope | Trust boundary / trade-off | Build decision |
|---|---|---|---|
| Mainnet / testnet | EVM JSON-RPC; accepted type-2 transactions | Same tooling, dramatically different observed fees | Rehearse on 1983; price and submit on 1990 |
| Foundry / Hardhat | Compile, sign, deploy and verify | Compiler target and source settings must match | Pin Paris baseline; preserve build metadata |
| QUSDC | Six-decimal ERC-20 with role-controlled supply | Token compatibility does not resolve bridge/admin risk | Validate units and assess backing separately |
| QIE Wallet | User-approved provider operations | Discovery collisions and hidden-testnet state | Prefer EIP-6963/`window.qie`; verify chain before writes |
| QIE ID / Pass | Naming plus consented partner claims | Hosted API and HMAC credentials; incomplete public ZK specification | Keep secrets backend-side; request minimum claims |
| Wallet MCP | Anonymous read tools | No signing/broadcast capability | Use for observation, not custody |
| ISO gateway | Payment-message preparation and settlement records | Mainnet/testnet documentation conflict; missing bodies | Partner-confirm schemas and network before funds |
| QIEDEX | Quotes and unsigned router transactions | Allowances, routing and changing reserves | Inspect, simulate and obtain wallet approval |
| Oracles | Published asset contracts; conflicting example ABIs | Network, scaling and freshness require validation | Check actual ABI and decimals; reject stale values |
| Safe | QIE-hosted Safe-derived frontend/gateway | Unofficial distribution; incomplete public deployment registry | Verify contracts and service routing before treasury use |

This comparison combines the documented interfaces and limitations above; it is a deployment prioritization, not a claim that every ecosystem service has equivalent production assurance. [61][63][23][43][25][24][21][33][35][57][47]

**Recommended build path:** start with a Paris-targeted contract, a QIE Wallet connection and a clearly labeled test asset; rehearse deployment and source verification on testnet. Move to mainnet only after refreshing fee estimates and confirming token/contract addresses. Add Pass, ISO payments, price-dependent logic or treasury custody only as their respective schemas, trust assumptions and failure handling are resolved. This keeps the hackathon's mainnet requirement from turning incomplete ancillary documentation into an avoidable funds risk. [23][22]

## References

1. *Release QIE-Mainnet-V3 · qieadmin/qiev3-mainnet · GitHub*. https://github.com/qieadmin/qiev3-mainnet/releases/tag/v3
2. *QIE Hackathon 3.0 — QIE*. https://www.qie.digital/hackathon
3. *QIE Wallet — QIE*. https://www.qie.digital/wallet
4. *✅ Post Deployment*. https://docs.qie.digital/developer-docs/smart-contract-deployment/post-deployment
5. *Testnet faucet — QIE*. https://www.qie.digital/faucet
6. *🌐 4. Access Mainnet or Testnet*. https://docs.qie.digital/getting-started-with-qie-blockchain/4.-access-mainnet-or-testnet
7. *QIEDEX*. https://qiedex.qie.digital/
8. *🧪 Deploy Using Hardhat | QIE Blockchain Docs*. https://docs.qie.digital/developer-docs/smart-contract-deployment/deploy-using-hardhat
9. *api.iso.qie.digital*. https://api.iso.qie.digital/
10. *QIE ID — QIE*. https://www.qie.digital/qie-id
11. *QIE ID*. https://id.qie.digital
12. *Swapping/Trading*. https://qiedex.qie.digital/features/swapping-trading
13. *QUSDC — QIE*. https://www.qie.digital/qusdc
14. *api.dex.qie.digital*. https://api.dex.qie.digital
15. *FAQ — QIE*. https://www.qie.digital/faq
16. *QUSDC — the official stablecoin of QIE Blockchain*. https://reserves.qie.digital/
17. *QIE Hackathon*. https://hackathon.qie.digital/terms
18. *Developers — QIE*. https://www.qie.digital/developers
19. *What Is QUSDC?*. https://docs.stable.qie.digital/what-is-qusdc
20. *Introduction*. https://docs.stable.qie.digital/
21. *QIE Wallet MCP*. https://mcp.qie.digital/
22. *QIE Hackathon*. https://hackathon.qie.digital/
23. *Deploy and verify your first Solidity contract on QIE testnet in 15 minutes - DEV Community*. https://dev.to/qieteam/deploy-and-verify-your-first-solidity-contract-on-qie-testnet-in-15-minutes-2i7b
24. *QIE Identity - Verify Once. Use Everywhere.*. https://qiepass.qie.digital/integration-docs
25. *👛 QIE Wallet Integration Guide for Websites*. https://docs.qie.digital/qie-wallet-integration-guide-for-websites
26. *Wallet fork – Workspaces*. https://safe.qie.digital
27. *🔮QIE-Oracle*. https://docs.qie.digital/qie-oracle
28. *⚙️ How to Integrate QIE Oracle in Smart Contracts | QIE Blockchain Docs*. https://docs.qie.digital/qie-oracle/developer-guide/how-to-integrate-qie-oracle-in-smart-contracts
29. *📦 Smart Contract Integration | QIE Blockchain Docs*. https://docs.qie.digital/qie-oracle/how-qie-oracle-works/smart-contract-integration
30. *QIE ID*. https://id.qie.digital/verify
31. *GitHub - qieadmin/qiev3-mainnet: This repo contain QIE mainnet binary. · GitHub*. https://github.com/qieadmin/qiev3-mainnet
32. *📚 Core Concepts*. https://docs.qie.digital/developer-docs/core-concepts
33. *api.iso.qie.digital*. https://api.iso.qie.digital/openapi.json
34. *QIE Blockchain API Documentation | NOWNodes Docs*. https://docs.nownodes.io/qie
35. *api.dex.qie.digital*. https://api.dex.qie.digital/openapi.json
36. *GitHub - qieadmin/QIE-Blockchain: This code contain QIE blockchain sourcecode · GitHub*. https://github.com/qieadmin/QIE-Blockchain
37. *QIE Mainnet QUSDC token details | Qie*. https://mainnet.qie.digital/token/0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5
38. *QUSDC Stable*. https://www.stable.qie.digital/transparency
39. *GitHub - zoopx-labs/qusdc: Source repository for smart contracts used by Circle's stablecoins on EVM-compatible blockchains*. https://github.com/zoopx-labs/qusdc
40. *QIE Testnet API docs - QIE Testnet developer tools | Qie*. https://testnet.qie.digital/api-docs
41. *mainnet.qie.digital*. https://mainnet.qie.digital/api/v2/blocks
42. *mainnet.qie.digital*. https://mainnet.qie.digital/api?module=contract&action=getabi&address=0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5
43. *Smart Contracts*. https://mainnet.qie.digital/api/v2/smart-contracts/0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5
44. *QIE Mainnet blockchain explorer - View QIE Mainnet stats | Qie*. https://mainnet.qie.digital/
45. *QIE Testnet blockchain explorer - View QIE Testnet stats | Qie*. https://testnet.qie.digital/
46. *safe.qie.digital*. https://safe.qie.digital/cgw/v1/chains/1983
47. *safe.qie.digital*. https://safe.qie.digital/cgw/v1/chains/1990
48. *testnet.qie.digital*. https://testnet.qie.digital/api/v2/blocks
49. *Qiev3 Mainnet*. https://api.github.com/repos/qieadmin/qiev3-mainnet/releases/tags/v3
50. *Smart Contracts*. https://testnet.qie.digital/api/v2/smart-contracts/verification/config
51. *Smart Contracts*. https://mainnet.qie.digital/api/v2/smart-contracts/verification/config
52. *Contract module RPC endpoints*. https://docs.blockscout.com/devs/apis/rpc/contract
53. *Blockscout Smart Contract Verification API*. https://docs.blockscout.com/devs/verification/blockscout-smart-contract-verification-api
54. *🌐 4. Configure Your Node*. https://docs.qie.digital/how-to-become-a-validator-on-qie-v3/4.-configure-your-node.md
55. *⚙️ 1. How to Run a Full Node on QIE V3*. https://docs.qie.digital/getting-started-with-qie-blockchain/1.-how-to-run-a-full-node-on-qie-v3.md
56. *🧪 Deploy Using Hardhat*. https://docs.qie.digital/developer-docs/smart-contract-deployment/deploy-using-hardhat.md
57. *📡 Reading Data from Oracle | QIE Blockchain Docs*. https://docs.qie.digital/qie-oracle/getting-started/reading-data-from-oracle
58. *📄 Deployed Contracts | QIE Blockchain Docs*. https://docs.qie.digital/qie-oracle/deployed-contracts
59. *📥 Query Examples | QIE-Oracle*. https://www.oracles.qie.digital/qie-oracle/deployed-contracts/query-examples
60. *📊 Table of Assets → Contract Mapping | QIE Blockchain Docs*. https://docs.qie.digital/qie-oracle/deployed-contracts/table-of-assets-contract-mapping
61. *mainnet.qie.digital*. https://mainnet.qie.digital/api/v2/transactions
62. *chains.cosmos.directory*. https://chains.cosmos.directory/qie
63. *testnet.qie.digital*. https://testnet.qie.digital/api/v2/transactions
