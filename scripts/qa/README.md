# Charta QA harness

Stub-wallet scripts for the hosted UI at https://charta.pages.dev. `qa-network.mjs` drives the real `/app` page in headless Chromium, and a stub wallet signs with a local QA key. It runs on QIE Testnet (1983) and QIE Mainnet (1990). `qa-two-wallet.mjs` also runs on both, chosen with `NETWORK`. The other scripts are mainnet only, except `publish-note-key-gas.mjs`, which is testnet only.

Mainnet scripts move real QUSDC and QIE. Run them only with explicit approval.

## Setup

1. Install the API dependencies. The scripts load ethers from `api/node_modules`: `cd api && npm ci`
2. Install puppeteer-core here: `cd scripts/qa && npm install`
3. Set `CHROME_PATH` to a Chromium binary.

## Keys and outputs

- Key files live outside the repo, with mode 0600. Point `QA_KEY_FILE` at them. Never commit, print, or copy a key into an output.
- JSON results go to `scripts/qa/out/` by default. That folder is gitignored.

## Scripts

| Script | What it does | Sends |
| --- | --- | --- |
| `make-mainnet-qa-key.mjs` | Writes a new QA key file. Refuses to overwrite. | No |
| `fund-mainnet-qa.mjs` | Sends 0.02 QIE and 0.01 QUSDC from the deployer to an empty QA key. | 2 transfers |
| `qa-network.mjs` | Runs the UI flow: fund a deal, split it, withdraw. `PREFLIGHT=1` stops before any funding. | 5 or 7 transactions, none with `PREFLIGHT=1` |
| `floor-test-mainnet-qa.mjs` | Sends one 0-value self-transfer with a 60,000 gas limit to measure billing. | 1 transaction |
| `refund-sweep-mainnet-qa.mjs` | Waits for each deal to expire, refunds it, then sweeps QUSDC and QIE to the deployer. `DEAL_IDS` lists the deals, comma separated. `DRY=1` only reads. | Up to 3 transactions per deal, none with `DRY=1` |
| `check-refund-mainnet.mjs` | Read-only check of the refund and sweeps. | No |
| `publish-note-key-gas.mjs` | Publishes the QA key's note key to the testnet registry twice and prints the gas each publish used. Testnet only. | 2 transactions (testnet) |
| `qa-two-wallet.mjs` | Two-wallet run of recipient claims in the UI, on testnet or mainnet (`NETWORK`). The recipient publishes its note key, the creator sends by key only, the recipient claims, and the creator reloads to recover its notes. Every page check is scoped to this run's deal ID, and the claim is checked to spend the note this run's split created. `PREFLIGHT=1` runs the read-only checks and stops before any page opens. Serve a build with `UI_URL`; it need not be the hosted site. | Up to 12 transactions on the chosen network, none with `PREFLIGHT=1` |

## Environment

| Variable | Used by | Meaning |
| --- | --- | --- |
| `QA_KEY_FILE` | every script that uses the key | Path to the 0600 key file |
| `CHROME_PATH` | `qa-network.mjs` | Chromium binary |
| `NETWORK`, `MODE`, `FULL`, `DEAL_QUSDC`, `SPLIT_QUSDC`, `DAYS`, `PREFLIGHT`, `UI_URL` | `qa-network.mjs` | Run settings, with defaults in the script |
| `OUT_FILE` | `qa-network.mjs`, `floor-test-mainnet-qa.mjs` | Output JSON path |
| `DEPLOYER_ADDRESS` | fund, refund and sweep, check | Deployer address |
| `DEPLOYER_KEYSTORE_DIR`, `DEPLOYER_PASS_FILE` | `fund-mainnet-qa.mjs` | Deployer keystore folder and its password file |
| `HARNESS_OUT` | `refund-sweep-mainnet-qa.mjs` | Output JSON of the matching `qa-network.mjs` or `qa-two-wallet.mjs` run |
| `DEAL_IDS` | `refund-sweep-mainnet-qa.mjs` | Comma separated deal IDs to refund. Defaults to the deal ID in `HARNESS_OUT` |
| `RESULT_FILE` | `refund-sweep-mainnet-qa.mjs`, `check-refund-mainnet.mjs` | Refund and sweep result JSON |
| `DRY` | `refund-sweep-mainnet-qa.mjs` | `1` reads state only and writes nothing |
| `RECIPIENT_KEY_FILE`, `UI_URL`, `MODE`, `DAYS` | `qa-two-wallet.mjs` | Recipient key file (0600, outside the repo), the build under test (default `http://127.0.0.1:4190`), the stub gas mode (`estimate-fail` by default, or `baseline`), and the deal expiry in days |
| `NETWORK` | `qa-two-wallet.mjs` | `testnet` (default) or `mainnet` |
| `PREFLIGHT` | `qa-two-wallet.mjs` | `1` runs the read-only checks and stops before any page opens |

## Mainnet run used on 2026-11-30

1. Create the key with `make-mainnet-qa-key.mjs`.
2. Fund it with `fund-mainnet-qa.mjs`.
3. Run `qa-network.mjs` with `PREFLIGHT=1`, then without it: `NETWORK=mainnet FULL=1 DEAL_QUSDC=0.01 SPLIT_QUSDC=0.004 DAYS=0.1 MODE=estimate-fail`.
4. Run `floor-test-mainnet-qa.mjs`.
5. Run `refund-sweep-mainnet-qa.mjs`. It waits for the deal to expire, then run `check-refund-mainnet.mjs`.

The results are recorded in [docs/handoffs/MAINNET-1990-QA-2026-11-30.md](../../docs/handoffs/MAINNET-1990-QA-2026-11-30.md).

## Mainnet two-wallet run on 2026-11-30

1. Fund the creator and the recipient. The creator needs the deal amount in QUSDC and both wallets need QIE for gas. The harness refuses to start without them.
2. Run `qa-two-wallet.mjs`: `NETWORK=mainnet UI_URL=https://charta.pages.dev QA_KEY_FILE=... RECIPIENT_KEY_FILE=... CHROME_PATH=/snap/bin/chromium DAYS=0.05 DEAL_QUSDC=0.01 SPLIT_QUSDC=0.004 RESEND_QUSDC=0.001`.
3. Refund both deals once they expire: `DEAL_IDS=<first>,<second> node refund-sweep-mainnet-qa.mjs`, then check with `check-refund-mainnet.mjs`.

The first mainnet attempt stopped on a slow chain scan. The read helper now asks every RPC endpoint at once and keeps the first answer, which took the same scan from 108.8 seconds down to 9.8 seconds. The results are recorded in [docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md](../../docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md).
