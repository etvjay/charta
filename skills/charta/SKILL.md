---
name: charta
description: Use when an agent needs to create, read, approve, or settle a multi-party deal on Charta (QIE), onboard a business with a verified .qie ID, get an API key, or move confidential QUSDC notes. Covers the hosted testnet API, the npm SDK and MCP server, and the safety rules for keys and mainnet.
---

# Charta for agents

Charta settles one multi-party deal in QUSDC on QIE. Each party reads only its own legs through an API, approvers sign each transfer, and suppliers claim payouts to one-time addresses. Confidential transfers (JoinSplit) hide amounts inside a funded deal with zero-knowledge proofs made in the browser.

## Quick facts

| Item | Value |
|---|---|
| Web app | https://charta.pages.dev (connect QIE Wallet, no key) |
| Hosted API | Testnet 1983 by default and mainnet 1990 with `network: "mainnet"` (SDK) or `CHARTA_API_URL` set to the mainnet API address (MCP). Wallet-only login, found through a public config file |
| SDK | `npm install charta-sdk ethers` |
| MCP server | `npx -y charta-mcp-server` (needs only `CHARTA_SIGNER_PRIVATE_KEY`) |
| Own API | `npx charta-api` |
| Testnet vault | `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b` |
| Testnet QUSDC (mock, public `mint`, 6 decimals) | `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e` |
| Mainnet 1990 vault / QUSDC | `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f` / `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5` |
| Testnet RPC / explorer | https://rpc4testnet.qie.digital / https://testnet.qie.digital |
| Docs | https://charta.pages.dev/docs and https://charta.pages.dev/llms.txt |

## Rules you must follow

1. **Never print, log, or commit a private key or API key.** Read keys from the environment. Use a dedicated signer wallet with no other funds.
2. **Mainnet moves real QUSDC.** Do not select mainnet or broadcast on chain 1990 unless the human has approved that exact action. Default to testnet 1983.
3. **Who sees what.** Scoped views are access control in the API, not cryptography. Whoever runs the API (the operator) can read the deal fields it stores. Claim payouts and funding totals are public on chain. Say this to users plainly.
4. **Do not invent amounts.** QUSDC has 6 decimals: 250.00 QUSDC is `"250000000"`.
5. **Check the exact transfer before approving.** An approver sees only a digest on chain. Confirm amounts with the party that built the transfer.
6. **A leg that names an `actorQieId` needs a verified QIE ID.** Otherwise the API returns 400.

## Connect

SDK, no URL and no key:

```ts
import { ChartaClient } from "charta-sdk";
import { Wallet } from "ethers";

const charta = new ChartaClient({ signer: new Wallet(process.env.CHARTA_SIGNER_PRIVATE_KEY!) });
const { deals } = await charta.listDeals();
```

To use your own API or a key, add `baseUrl` and `apiKey`.

MCP config:

```json
{ "mcpServers": { "charta": { "command": "npx", "args": ["-y", "charta-mcp-server"], "env": { "CHARTA_SIGNER_PRIVATE_KEY": "<dedicated signer key>" } } } }
```

MCP tools: `charta_create_deal`, `charta_list_deals`, `charta_get_deal`, `charta_get_scoped_view`, `charta_get_receipt`, `charta_establish_business`, `charta_resolve_qie_id`, `charta_ingest_pain001`, `charta_compliance_report`, `charta_qiedex_quote`.

## Onboard a business and get an API key

Everything is signed by the business wallet. No key is needed to start.

1. **Register.** `await charta.establishBusiness({ qieId: "acme.qie", legalName: "Acme Ltd", jurisdiction: "SG", spendingPubKey: signer.signingKey.compressedPublicKey })`. The profile starts with `operatorVerifiedAt: null`. A name belongs to the first wallet that registers it.
2. **Wait for a verifier.** A verifier wallet listed by the API operator reviews the business and calls `verifyQieId("acme.qie")`. A verifier cannot verify its own name. Check progress with `resolveQieId("acme.qie")`. Changing the legal name, country, or key clears verification.
3. **Create a key.** Once verified: `const k = await charta.issueApiKey(signer.address, "acme.qie", "ORG_ADMIN")`. `k.rawApiKey` is shown once. Store it in a secret manager.
4. **Use it.** `new ChartaClient({ signer, apiKey: k.rawApiKey })`, or set `CHARTA_API_KEY` for the MCP server. A key only works with a signature from the same wallet.
5. **Prove it works.** `listApiKeys()` lists the key. `resolveQieId` shows `operatorVerifiedAt` to anyone who calls the API. `revokeApiKey(keyId)` ends a key.

The web app has the same steps at /app/business.

## Create, fund, approve, claim

1. `charta.createDeal(sheet, idempotencyKey)` returns `dealIdBytes32`, `dealSalt`, `dealRoot`, `commitments`, `legThresholds`. A leg needs `legIndex`, `title`, `amountBaseUnits`, `approvalThreshold`, `approverAddresses`, `observerAddresses`, `terms`, and the two redaction lists. Name the supplier with `actorQieId` (verified) or `actorAddress` plus `actorSpendingPubKey`.
2. The originator wallet approves QUSDC to the vault, then calls `createAndFundDeal(dealIdBytes32, dealSalt, dealRoot, totalAmount, expiresAt, commitments, legThresholds)` on the vault. The total must equal the sum of the legs.
3. The originator grants a mandate (`grantMandate`) to who may approve and claim each leg.
4. An approver calls `approveTransfer(dealId, legIndex, transferDigest)`.
5. The supplier signs a claim. The API relays it (`relayClaim`) and pays gas. Read the receipt with `getReceipt(dealId, legIndex)`.

The web app does steps 2 to 5 from the wallet at /app.

## Confidential transfers (testnet or mainnet)

The Transfers page at /app/transfers funds a one-note deal, splits it with a JoinSplit proof (about 30 seconds), and withdraws a note with a claim proof (about 15 seconds). On testnet, the **Get 100 test QUSDC** button mints free mock QUSDC. Only the deal creator can move notes in this version. Withdrawing makes the amount and address public. Agents without a browser should use the page through a wallet-capable browser tool, not reimplement the proofs.

## Errors

| Code | Meaning |
|---|---|
| 400 `QIE ID ... is not established and operator-verified` | Register the name and wait for verification |
| 401 | Bad or expired signature, replayed nonce, or unknown key |
| 403 `QIE ID must be verified ...` | You asked for a key before verification |
| 403 `Not authorized to verify QIE IDs` | Your wallet is not a listed verifier |
| 409 on `/joinsplit` | API-created deals are payout-only today |
| 409 on establish | The name belongs to another wallet |
| 503 on x402 | Pay-per-deal is off |

## Not built

A shielded pool, owner-bound notes, viewing keys, and payouts without public amounts are roadmap items. Do not promise them.
