# QIE Wallet "missing revert data" on approve

Date: 2026-11-30. Scope: the hosted UI (charta.pages.dev and charta-eight.vercel.app) on QIE Testnet (1983) and QIE Mainnet (1990).

## Symptom

Funding a deal in QIE Wallet fails at the approve step with "missing revert data".

## What the message means

Ethers v6 reports `CALL_EXCEPTION: missing revert data` when the node's answer to `eth_estimateGas` carries no revert data. The contract did not revert. The estimate call itself failed. The wallet's own error text is kept in `error.info.error.message`. The UI used to show ethers' full text instead, which includes the transaction calldata and hides the wallet's message.

## Where the failure is

Read-only RPC checks show the chain answers the same estimate without error:

| Network | Call | Result |
|---|---|---|
| QIE Mainnet 1990 | approve on QUSDC `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, from a funded and a zero-balance account, at 1 to 10 gwei, with and without fee fields | 46,949 gas every time |
| QIE Testnet 1983 | approve on MockQUSDC | 46,119 gas |
| QIE Testnet 1983 | approve on the mainnet QUSDC address (no code there) | 21,596 gas |

So the failing estimate is the wallet's own call, not the chain, the token, or a zero balance. A wrong network alone does not explain it either, because the no-code case also estimates. Our preflight checks the chain ID and contract code before each write and names those problems directly.

## What our app did

1. Every write relied on the wallet's estimate. Only the approve had a fallback (commit 6d53f7b). The stub-wallet run on the hosted site showed the approve passing and the next write, `createAndFundDeal`, failing with the same message.
2. The alert showed ethers' full text, including calldata.

## Change

- Seven kinds of wallet write retry once with a fixed gas limit when the wallet's estimate fails with no revert data: approve, create and fund deal, grant mandate, approve transfer (two per flow), transfer with proof, claim with proof, and test QUSDC mint.
- Real reverts (which carry data) and rejections in the wallet are not retried.
- If the retry also fails, the error quotes the wallet's answer to both attempts and drops the calldata.
- Each fixed limit is at least twice the gas measured on QIE Testnet. The guard is `FALLBACK_GAS` in `ui/src/chain/preflight.ts`, tested in `ui/src/chain/preflight.test.ts`.

| Write | Gas measured on QIE Testnet | Fallback limit |
|---|---|---|
| approve | 46,119 | 120,000 |
| create and fund deal | 239,183 | 480,000 |
| grant mandate | 122,367 | 250,000 |
| approve transfer | 135,996 | 280,000 |
| transfer with proof | 504,093 | 1,500,000 |
| claim with proof | 429,653 | 1,500,000 |
| test QUSDC mint | 34,050 | 150,000 |

## Stub-wallet QA on the hosted site

The stub wallet makes `eth_estimateGas` fail with code -32603 for every contract call. It reproduces the symptom. It does not show QIE Wallet's internals.

Four runs on 2026-11-30. Each run funds a deal (approve, create, grant), splits and sends a note, and withdraws to tokens. Run B also minted 100 test QUSDC first.

| Run | Site | Stub wallet | Estimates failed | Sends with a fixed limit | Result |
|---|---|---|---|---|---|
| A | charta.pages.dev | estimates work | 0 of 7 | 0 of 7 | all pass |
| B | charta.pages.dev | every contract call estimate fails | 8 of 8 | 8 of 8 | all pass |
| C | charta.pages.dev | estimates fail, and sends without a gas limit are refused | 7 of 7 | 7 of 7 | all pass |
| D | charta-eight.vercel.app | every contract call estimate fails | 7 of 7 | 7 of 7 | all pass |

All 41 QA transactions in the last 300 blocks of QIE Testnet have status 1. The check was read-only, against https://rpc4testnet.qie.digital/.

## Gas billing on QIE Testnet

The receipts show that QIE Testnet bills at least half the gas limit. Standard EVM chains report the gas the call uses as gasUsed.

| Write | Fixed limit (runs B to D) | Billed (gasUsed) | Gas the call used (run A) |
|---|---|---|---|
| approve | 120,000 | 60,000 | 46,119 |
| create and fund deal | 480,000 | 240,000 | 229,339 |
| grant mandate | 250,000 | 125,000 | 122,355 |
| approve transfer | 280,000 | 140,000 | 135,984 |
| transfer with proof | 1,500,000 | 750,000 | 493,171 |
| approve transfer (claim) | 280,000 | 140,000 | 74,992 |
| claim with proof | 1,500,000 | 750,000 | 419,859 |
| test QUSDC mint | 150,000 | 75,000 | 34,050 (estimate) |

- Writes sent with a fixed limit (23 in the scan): billed gas was exactly half the limit.
- Writes sent without one (18 in the scan): billed gas equalled the gas the call used.
- Three 0-value self-transfers from the QA account, sent for this check, with limits 21,000, 60,000, and 100,000: billed 21,000, 30,000, and 50,000. Standard EVM chains report 21,000 for all three. They paid a 1 gwei tip, about 0.0001 QIE in total.
- In each single-transaction block, the block's gasUsed equals the receipt's.

The rule that fits all 44 transactions: billed gas = max(gas the call used, gas limit / 2).

Cost: at the testnet gas price of 7 wei per gas, the extra is negligible. Mainnet's gas price was 1.125 gwei when checked (base fee 1 gwei). At that price the extra on the fallback path is up to about 0.00037 QIE for one write, the claim with proof. Mainnet was not checked for this billing rule.

We have not changed the fixed limits. Setting each limit at about twice the measured gas would remove most of the extra and still meets the test guard. Lowering them is an open decision.

## Not known yet

- QIE Wallet's real estimate error. This was not run against the real QIE Wallet.
- If QIE Wallet also ignores the gas limit that Charta sends, this change will not help. The alert will then quote the wallet's answer, which the QIE team needs to see.
- Why QIE Testnet bills at least half the gas limit. Standard EVM chains do not. Ask the QIE team whether this is intended.
- Whether mainnet bills the same way. Only testnet was checked.
- If a call reverts but the node gives no revert data, the fallback sends it once more with a fixed limit, and the billing rule above would apply. A revert with data is not retried.

## Next

Retest QIE Wallet on QIE Testnet at https://charta.pages.dev. If it still fails, copy the full text of the alert.
