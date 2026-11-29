# Quickstart

## Before you start

You need Node.js 22 or newer and a wallet on QIE Testnet (chain 1983). Charta runs a hosted testnet API and web app, so you do not need to run anything or get an API key. The SDK and MCP server find the hosted API by themselves.

The current testnet deployment:

| Contract | Address |
|---|---|
| ConfidentialDealVault | `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b` |
| MockQUSDC (6 decimals, public `mint`) | `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e` |

RPC: `https://rpc4testnet.qie.digital/`. Explorer: `https://testnet.qie.digital`. The explorer does not index this deployment yet, so source verification is pending. The mainnet vault is verified on the explorer; see the Status section on the docs home page.

You need a little test QIE for gas. Get it from the QIE faucet. Test QUSDC is free: the web app has a **Get 100 test QUSDC** button on the Transfers page.

## Use the web app

Open the app at `/app` and connect any wallet that supports EVM networks, such as QIE Wallet, Keplr or Bitget. If the wallet does not know QIE yet, the app offers to add the network (chain 1990 or 1983, with the RPC address) when you switch. There is no API URL or key to enter. Your wallet signature is your login, and you act as a limited user: you can create and read deals, but you cannot issue API keys, register webhooks, or verify QIE IDs. The network toggle at the top picks the hosted testnet or mainnet API. Mainnet moves real QUSDC, so start on testnet. The Transfers page talks to the chain directly and needs no API.

## Use the SDK

```bash
npm install charta-sdk ethers
```

```ts
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";

const signer = new Wallet(process.env.CHARTA_PRIVATE_KEY!);
// No URL and no API key: the client finds the hosted API and signs with your wallet.
const charta = new ChartaClient({ signer });
const { deals } = await charta.listDeals();
```

To use your own API, pass `baseUrl` (and `apiKey` if you issued one).

## Run your own API (optional)

Run your own API if you want to control who can read the stored deal fields. Copy `.env.example` to `.env` at the repository root and set these variables:

| Variable | Value |
|---|---|
| `API_KEYS_JSON` | Bootstrap keys as JSON: `{"your-api-key":{"actorAddress":"0xYourWallet","qieId":"acme.qie"}}`. Leave it out and set `ALLOW_WALLET_ONLY_AUTH=true` for wallet-only access. |
| `QIE_RPC_URL` | `https://rpc4testnet.qie.digital/` |
| `QIE_VAULT_ADDRESS` | The vault address above |
| `QIE_CHAIN_ID` | `1983` |

Or run it from npm: `npx charta-api`. From the repository, the API reads the process environment, not the `.env` file itself:

```bash
set -a; . ./.env; set +a
cd api
npm install
npm run dev
curl http://127.0.0.1:4000/health
```

The health call returns `{"status":"ok","service":"qie-scoped-deal-api"}`.

## Create and fund a deal

```ts
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";

const signer = new Wallet(process.env.CHARTA_PRIVATE_KEY!);
const charta = new ChartaClient({ signer });

const deal = await charta.createDeal(
  {
    dealId: "PO-2026-0042",
    expiresAt: Math.floor(Date.now() / 1000) + 86400,
    legs: [
      {
        legIndex: 0,
        title: "Raw materials",
        actorQieId: "supplier.qie",
        amountBaseUnits: "250000000", // 250.00 QUSDC
        approvalThreshold: 1,
        approverAddresses: [signer.address],
        terms: { deliveryPort: "Singapore" },
      },
    ],
  },
  "idem-po-2026-0042"
);
```

Every leg that names an `actorQieId` needs an established QIE ID that the API operator has verified. The originator wallet then funds the vault with `createAndFundDeal`, using `deal.dealIdBytes32`, `deal.dealSalt`, `deal.dealRoot`, the total amount in base units, the expiry, `deal.commitments`, and `deal.legThresholds`.

## Read a scoped view

```ts
const view = await charta.getScopedView("PO-2026-0042");
```

Run it with each party's wallet. Each caller gets only its own legs.

In the web app at `/app`, open a deal by its ID, and open a leg to approve, claim, or read the receipt. The wallet signs each request.

The same page runs the write steps from your wallet: **Create and fund** (paste the deal JSON; it approves QUSDC, then funds the vault), **Grant mandate** (originator, per leg), **Approve transfer** (approver, with the transfer digest from the party that built the transfer), **Claim payout** (the actor signs, the API relays; the payout is public on chain), and **Receipt**. Pick the network first. Mainnet moves real QUSDC.

On the hosted API nobody can verify a QIE ID yet, so a leg that names an `actorQieId` is rejected there. To use QIE IDs, run your own API and list a verifier wallet in `QIE_VERIFIER_ADDRESSES`. The Transfers page does not use QIE IDs.

## Check the exact transfer before approving

An approver sees only a transfer digest on chain. Check amounts with the party that built the transfer before calling `approveTransfer`.
