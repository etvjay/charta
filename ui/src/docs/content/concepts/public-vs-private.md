# What is public

Charta limits who can read deal terms through the API. It does not hide everything on chain. This page lists what each audience can see.

## Public on chain

- Deal existence and `dealId`, the originator, the expiry, and the funded total.
- Leg count, approval thresholds, the `dealRoot`, and leg commitments (hashes).
- Mandates: grantee address, leg bitmask, cap, and expiry. Revocations too.
- Recipient wallets for Transfers-page sends. The sender grants each recipient a mandate before the send, so the wallet is public. The note sent to it stays encrypted.
- Published note keys. A wallet that publishes its note key to the registry emits `NoteKeyPublished`, which names the wallet and its public key. Anyone can read the mapping, so a published note key identifies its owner. The note private key is never published and never leaves the browser.
- Approvals: approver address, transfer digest, and approval count.
- Spent nullifiers (`NoteSpent`) and refunds (`DealRefunded`, with the amount).
- Encrypted JoinSplit output notes (`EncryptedNoteCreated`). Only their recipients can read them.
- Claim payouts. The amount and the stealth destination appear in the ERC-20 `Transfer` log, and `ConfidentialReceiptAnchored` carries the amount and nullifier. Claim payouts are public.

## Hidden from chain observers

- Amounts and output recipients of JoinSplit transfers. A JoinSplit splits one note into two encrypted output notes with a PLONK proof and creates no ERC-20 `Transfer` log.
- The amount of a note sent from the Transfers page. Only its commitment and ciphertext appear on chain.
- The note private key of a sender or a recipient. It never leaves the browser, and it is not on chain in any form.
- Approvers see only a transfer digest. An approver who must check amounts needs the openings from the party that built the transfer, shared off chain.

API-created deals are payout-only today. The JoinSplit relay returns `409` for them because API legs commit with keccak256, which the JoinSplit circuit cannot verify.

## Off chain, at the API operator

The operator is whoever runs the API server. For the hosted testnet and mainnet APIs that is the Charta project. If you run your own API, it is you. Each deal lives on one API, so you choose your operator by choosing which API you use. The operator does not hold funds: only the contracts do.

The operator stores deal records in plaintext: the total amount, and for each leg the title, amount, terms, actor, observer and approver addresses, redaction lists, and the stealth envelope. The operator can read what it stores.

## Scoped views

Scoped views remove term keys by role. The originator sees every term. Each leg's amount is returned to every role that can see the leg. The stealth envelope goes only to the actor. Scoped views are access control. They do not protect against chain observers or the operator.

## Trust assumptions

- The PLONK keys come from the public Perpetual Powers of Tau ceremony (PSE power 15). There is no single-operator trusted setup on the live path.
- Spend ownership of a note is not enforced by the circuit. This is a documented residual risk.

## Privacy model and roadmap

Charta has three privacy layers, and they differ in strength.

1. **Chain observers, confidential transfers.** Cryptographic. After a deal is funded, a JoinSplit transfer shows only note commitments, ciphertext, and a PLONK proof. Amounts and output recipients are hidden. Notes made and proved in the browser never reach the API.
2. **Chain observers, funding and payouts.** Not hidden. The funded total, claim payouts, and withdrawals show their amounts and addresses on the token contract. Each spend also reveals which note it consumes, so spends inside one deal can be linked.
3. **Roles inside an API deal.** Access control, not cryptography. The API stores deal fields in plaintext and filters them per role. The operator can read them, and a bug in the API could expose them. The contracts still stop the API from moving funds: claims need an on-chain mandate, an approval of the exact transfer, and a valid proof. It can censor or delay a relay.

A shielded pool would close the gaps in layer 2 and the spend-authority gap. It is one shared set of notes under a single Merkle root, where a spend proves that it consumes some note in the tree without saying which one.

Roadmap, not built:
- A shared note tree, so spends are unlinkable and anonymity sets grow with use.
- An owner key inside the circuits, so only a note's recipient can spend it and the sender no longer can.
- Optional viewing keys, so one party's notes can be shown to an auditor.
- Relayed withdrawals, so gas payment does not link wallets.
- Poseidon commitments for API-created legs, so API deals can use confidential transfers.

Entry and exit amounts stay public even in a pool unless deposits use fixed denominations or batching. Each roadmap item needs new circuits or contracts and a security review first.
