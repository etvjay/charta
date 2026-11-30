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

Commits 8b9a8aa (fixed fallback limits) and 6aba0c1 (fallback limit sized per call from the RPC).

- Seven kinds of wallet write retry once when the wallet's estimate fails with no revert data: approve, create and fund deal, grant mandate, approve transfer (two per flow), transfer with proof, claim with proof, and test QUSDC mint.
- Real reverts (which carry data) and rejections in the wallet are not retried.
- The retry's gas limit is twice the gas that QIE's official RPC estimates for that same call. Charta asks the RPC, not the wallet, so this works whatever the wallet can estimate. The request goes from the browser to https://rpc4testnet.qie.digital/ on testnet or https://rpc1mainnet.qie.digital/ on mainnet before the transaction is sent. It carries the same calldata the transaction will have, which is public once sent.
- If the RPC cannot answer, the retry uses a fixed limit from `FALLBACK_GAS` in `ui/src/chain/preflight.ts`. Each fixed limit is at least twice the gas measured for that write on QIE Testnet. The first fixed limits were higher.
- If the retry also fails, the error quotes the wallet's answer to both attempts and drops the calldata.

| Write | Gas measured on QIE Testnet | First fixed limit | Fixed limit now (used only if the RPC cannot answer) |
|---|---|---|---|
| approve | 46,119 | 120,000 | 100,000 |
| create and fund deal | 239,183 | 480,000 | 480,000 |
| grant mandate | 122,367 | 250,000 | 250,000 |
| approve transfer | 135,996 | 280,000 | 280,000 |
| transfer with proof | 504,093 | 1,500,000 | 1,020,000 |
| claim with proof | 429,653 | 1,500,000 | 870,000 |
| test QUSDC mint | 34,050 | 150,000 | 70,000 |

The guard for the fixed limits is a test in `ui/src/chain/preflight.test.ts`. The UI suite passes 197 of 197 tests across 18 files, and the build is clean.

## Stub-wallet QA on the hosted site

The stub wallet makes `eth_estimateGas` fail with code -32603 for every contract call. It reproduces the symptom. It does not show QIE Wallet's internals.

Four runs on 2026-11-30, after commit 6aba0c1. Each run funds a deal (approve, create, grant), splits and sends a note, and withdraws to tokens: seven wallet sends. The runs used a headless browser with `FULL=1`.

| Run | Site | Stub wallet | Estimates failed | Gas limit on each send | Result |
|---|---|---|---|---|---|
| A | charta.pages.dev | estimates work | 0 of 7 | the wallet's own estimate | all pass |
| B | charta.pages.dev | every contract call estimate fails | 7 of 7 | 2 times the RPC estimate | all pass |
| C | charta.pages.dev | estimates fail, and sends without a gas limit are refused | 7 of 7 | 2 times the RPC estimate | all pass |
| D | charta-eight.vercel.app | every contract call estimate fails | 7 of 7 | 2 times the RPC estimate | all pass |

Checked on the chain, read-only, over the block range of each run: all 28 QA transactions have status 1, and each one's gas limit equals the limit the stub recorded for it. No run had page errors.

The earlier round, with fixed limits only (commit 8b9a8aa), also passed all four runs.

The test mint from the page was not needed in these runs, because the account already held enough test QUSDC. The mint path is covered by unit tests only.

## Gas billing on QIE Testnet

QIE Testnet bills the larger of the gas the call used and half the gas limit. Standard EVM chains bill the gas the call used. The receipts show this on every transaction checked, including the 21 fallback sends in runs B to D.

| Write | First fixed limit | Billed then (half of that limit) | Gas limit now, 2 times the RPC estimate (run B) | Billed now | Gas used (run A, wallet's estimate) |
|---|---|---|---|---|---|
| approve | 120,000 | 60,000 | 92,238 | 46,119 | 46,119 |
| create and fund deal | 480,000 | 240,000 | 478,342 | 239,171 | 229,387 |
| grant mandate | 250,000 | 125,000 | 244,734 | 122,367 | 122,367 |
| approve transfer | 280,000 | 140,000 | 271,992 | 135,996 | 135,996 |
| transfer with proof | 1,500,000 | 750,000 | 1,006,450 | 503,225 | 495,079 |
| approve transfer (claim) | 280,000 | 140,000 | 150,008 | 75,004 | 75,004 |
| claim with proof | 1,500,000 | 750,000 | 863,366 | 431,683 | 419,455 |
| test QUSDC mint | 150,000 | 75,000 | not run this round | not run this round | 34,050 (estimate) |

Earlier evidence, from the scan before this round:

- Writes sent with a fixed limit (23 in the scan): billed exactly half the limit.
- Writes sent without one (18 in the scan): billed the gas the call used.
- Three 0-value self-transfers from the QA account, with limits 21,000, 60,000, and 100,000: billed 21,000, 30,000, and 50,000. Standard EVM chains report 21,000 for all three. They paid a 1 gwei tip, about 0.0001 QIE in total.
- In each single-transaction block, the block's gasUsed equals the receipt's.

The rule that fits all of the above: billed gas = max(gas the call used, gas limit / 2).

With the limit at twice the estimate, the chain bills about the estimate. In run A, the wallet's estimate was 0 to about 4 percent above the gas used, so on testnet this costs up to about 4 percent more than the gas used.

Mainnet's gas price was 1.125 gwei when checked (base fee 1 gwei). At that price a claim with proof now bills about 0.00049 QIE on the testnet rule, against about 0.00084 QIE with the first fixed limit. Mainnet's billing rule was not checked.

## Not known yet

- QIE Wallet's real estimate error. This was not run against the real QIE Wallet.
- If QIE Wallet also ignores the gas limit that Charta sends, this change will not help. The alert will then quote the wallet's answer, which the QIE team needs to see.
- Why QIE Testnet bills half the gas limit when that is more than the gas used. Standard EVM chains do not. Ask the QIE team whether this is intended.
- Whether mainnet bills the same way. Only testnet was checked. Under either rule, the twice-the-estimate limit costs no more than about 4 percent above the gas used, based on the testnet numbers.
- If a call would revert but the wallet's estimate fails with no revert data, the retry sends it once more. The RPC gives no estimate for a call that reverts, so the fixed limit is used, and on testnet a reverted send bills up to half that limit. A revert with data is not retried.

## Next

Retest QIE Wallet on QIE Testnet at https://charta.pages.dev. If it still fails, copy the full text of the alert.
