# Quickstart

## Before you start

You need Node.js 22 or newer and a funded wallet on QIE Testnet (chain 1983). The SDK and MCP server are not on npm yet, so build them from the repository.

The current testnet deployment:

| Contract | Address |
|---|---|
| ConfidentialDealVault | `0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b` |
| MockQUSDC (6 decimals) | `0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e` |

RPC: `https://rpc4testnet.qie.digital/`. Explorer: `https://testnet.qie.digital`. The explorer does not index this deployment yet, so source verification is pending.

## Run the API locally

Copy `.env.example` to `.env` at the repository root and set these variables:

| Variable | Value |
|---|---|
| `API_KEYS_JSON` | Bootstrap keys as JSON: `{"your-api-key":{"actorAddress":"0xYourWallet","qieId":"acme.qie"}}` |
| `QIE_RPC_URL` | `https://rpc4testnet.qie.digital/` |
| `QIE_VAULT_ADDRESS` | The vault address above |
| `QIE_CHAIN_ID` | `1983` |

The API reads the process environment, not the `.env` file itself. Export the file, then start it:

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
const charta = new ChartaClient({
  baseUrl: "http://127.0.0.1:4000",
  apiKey: process.env.CHARTA_API_KEY!,
  signer,
});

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

Every leg that names an `actorQieId` needs an established, operator-verified QIE ID. The originator wallet then funds the vault with `createAndFundDeal`, using `deal.dealIdBytes32`, `deal.dealSalt`, `deal.dealRoot`, the total amount in base units, the expiry, `deal.commitments`, and `deal.legThresholds`.

## Read a scoped view

```ts
const view = await charta.getScopedView("PO-2026-0042");
```

Run it with each party's API key and wallet. Each caller gets only its own legs.

You can also use the web app at `/app`. On the connect page, enter the API URL and your API key, then connect QIE Wallet. Then open a deal by its ID, and open a leg to approve, claim, or read the receipt. The wallet signs each request. The API must list the app's origin in `CORS_ALLOWED_ORIGINS`. The app holds the key in memory only, so a reload clears it.

The same page runs the write steps from your wallet: **Create and fund** (paste the deal JSON; it approves QUSDC, then funds the vault), **Grant mandate** (originator, per leg), **Approve transfer** (approver, with the transfer digest from the party that built the transfer), **Claim payout** (the actor signs, the API relays; the payout is public on chain), and **Receipt**. Pick the network first. Mainnet moves real QUSDC.

## Check the exact transfer before approving

An approver sees only a transfer digest on chain. Check amounts with the party that built the transfer before calling `approveTransfer`.
