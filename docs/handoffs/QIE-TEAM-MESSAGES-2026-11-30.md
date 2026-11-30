# QIE team messages, drafted 2026-11-30

These are drafts for the owner to send. They are not sent from this repo. Each one is self contained, so they can go in any order or on their own.

Supporting records: `docs/handoffs/QIE-WALLET-GAS-ESTIMATE-2026-11-30.md` for messages 1 and 2, and `docs/handoffs/MAINNET-1990-QA-2026-11-30.md` for message 3.

---

## Message 1: QIE Wallet reports "missing revert data" when it estimates a call

Subject: QIE Wallet estimate failure on approve (block 1983 and 1990)

Hello QIE team,

Funding a deal in QIE Wallet fails at the approve step with "missing revert data". The same call succeeds when we estimate it ourselves against your RPC. We think the failure is in the wallet's estimate request rather than in the contract, and we would like to know whether you have seen it.

What we measured, read only against your RPC:

- QIE Mainnet 1990: approve on QUSDC `0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5`, from a funded account and from a zero balance account, at 1 to 10 gwei, with and without fee fields. Every estimate came back at 46,949 gas with no error.
- QIE Testnet 1983: approve on MockQUSDC came back at 46,119 gas.
- QIE Testnet 1983: approve on the mainnet QUSDC address, where there is no code, came back at 21,596 gas.

So the chain answers the same estimate that the wallet reports as failing. The contract is not reverting. Ethers v6 reports `CALL_EXCEPTION: missing revert data` when the node's answer carries no revert data, and it hides the wallet's own error text behind the calldata.

What we changed on our side, in case it helps you reproduce: every write now retries once when the wallet's estimate fails with no revert data, and the retry carries a gas limit of twice what your RPC estimates for that exact call. We ask your RPC rather than the wallet, so it does not depend on what the wallet can estimate. The request goes from the browser to `https://rpc4testnet.qie.digital/` on testnet or `https://rpc1mainnet.qie.digital/` on mainnet, and it carries the same calldata the transaction will have, which is public once sent.

Could you check whether QIE Wallet sends `eth_estimateGas` in a form your node rejects, or replaces the node's answer with its own error? If it still fails on our side with the retry in place, the app shows the full text of the wallet's answer to both attempts, and we would be glad to send you that text verbatim.

Thank you,
Charta team

---

## Message 2: the gas limit is billed even when the call uses less

Subject: QIE bills max(gas used, gas limit / 2)

Hello QIE team,

On both QIE Testnet 1983 and QIE Mainnet 1990 we see gas billed as the larger of the gas the call used and half the gas limit. On a standard EVM chain only the gas used is billed. We would like to know whether this is intended, because it changes how an application should set a gas limit.

The clearest example is a 0-value self-transfer:

| Gas limit | Gas used | Billed | Billed on a standard chain |
|---|---|---|---|
| 21,000 | 21,000 | 21,000 | 21,000 |
| 60,000 | 21,000 | 30,000 | 21,000 |
| 100,000 | 21,000 | 50,000 | 21,000 |

On QIE Mainnet 1990 that 60,000 limit transfer is `0x04fffcdbabcdb19311acd97bd2380f7f8f642a4dc8fc850ea4f51cc17480819b`, in block 12276503, and it billed 30,000 gas. Every other receipt we checked follows the same rule, including the contract writes in our mainnet QA run, where each limit was exactly twice its gas used and the extra margin cost nothing because the floor was below the gas used.

The rule that fits everything we measured is: billed gas = max(gas the call used, gas limit / 2).

We have adapted to it. Our writes now carry a limit of twice what your RPC estimates, so the billed amount lands at about the estimate, within about 4 percent of the gas actually used. We would still like to know whether the half-limit floor is intended, and whether it will hold on future upgrades, since it decides how much a limit costs before a transaction is sent.

Thank you,
Charta team

---

## Message 3: chain 1983 is listed as "Krown Mainnet", and 1990 is not listed at all

Subject: chain 1983 name and missing chain 1990 entry in ethereum-lists

Hello QIE team,

The chain list at `https://chainid.network/chains.json` has two problems for QIE:

- Chain 1983, which is your testnet, is listed as "Krown Mainnet", with the RPC `https://mainnet.krown.network`.
- Chain 1990, which is your mainnet, is not in the list at all. We checked the whole file, 2,909 entries, and there is no entry for 1990.

Together these are worse than a naming clash. A wallet or tool that reads the list finds one QIE chain and it is the testnet, presented as a mainnet. So the testnet gets the mainnet treatment, and the real mainnet is missing. That leads to phishing warnings on the testnet and to people adding the wrong chain to a wallet.

We hit this ourselves: our app warns when a wallet is on the mainnet preset, and a testnet address showing up under a "Mainnet" label made that warning unreadable. Other projects using the chain list hit the same thing.

Could you:

1. Rename the 1983 entry to something like "QIE Testnet" and point its RPC at `https://rpc1testnet.qie.digital`, so the list does not present the testnet as a mainnet.
2. Add an entry for 1990 as "QIE Mainnet", with the RPC `https://rpc1mainnet.qie.digital` and the explorer `https://mainnet.qie.digital`.

The chain ID and the RPC endpoints do not need to change, only the list entry. We are happy to send a pull request to the chain list if that is easier than editing it yourselves.

Thank you,
Charta team

---

## Notes for the owner

- Message 1 names the app's fallback behaviour. That is on purpose: it tells the QIE team what to expect in the log and it explains why our app still works when their wallet does not. If you would rather not describe the workaround, send it as a shorter question and attach the measurement table.
- Message 2 is the most useful one for the project, because the billing rule affects every application on the chain, not only ours. The 60,000 limit transaction is on mainnet and can be checked by anyone with a block explorer.
- Message 3 is a small fix for them. The phishing reports we raised are the reason we want the name changed. The chain list entry for 1983 says "Krown Mainnet" and points at `https://mainnet.krown.network`, and there is no entry for 1990 in the file.
