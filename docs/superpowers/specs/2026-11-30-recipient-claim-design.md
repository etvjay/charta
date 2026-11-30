# Recipient claims with on-chain note keys

Date: 2026-11-30. Status: approach chosen (on-chain key registry, the sender pastes the note key only). Two builder checks are done, and the second one's findings are applied. Mainnet fallback: option A (see Phases). Open: your approval of this document. Deadline 22:59 UTC. Code freeze 19:00 UTC.

## Intent

A creator should be able to send a confidential transfer by pasting only the recipient's note key. The app finds the recipient's wallet on chain. The recipient should see the note after connecting, then claim it in the app. Today only the deal creator can move notes. A recipient can read pasted ciphertext and nothing more. Notes also travel by copy and paste, which passes the spend secret through a chat.

## Goals

1. The creator pastes the recipient's note key and nothing else. The app reads the wallet published for that key, shows it, and waits for the creator's confirmation before anything is sent.
2. The recipient publishes their note key once per wallet. Publishing takes two wallet signatures for the determinism check (once per browser session), one note-key signature made locally, and one transaction from the wallet.
3. The recipient connects, signs, and sees the notes they can claim.
4. The recipient claims with the existing approve-then-claim flow.
5. The creator can recover their own notes after a reload, for new deals.
6. No server receives a note key or a plaintext note.
7. The vault contract does not change.

## Non-goals

- Changing `ConfidentialDealVault`. A separate registry contract is added.
- Recovering notes for deals made before this change. Their secrets are random and not on chain.
- Hiding the recipient's wallet from the chain. See the trade-offs.
- Hiding claim payouts. They stay public, as today.
- Changing hosted, SDK, and MCP deals. Their actors keep claiming on the leg page. You chose this on 2026-11-30.
- Sending onward. A recipient can claim, but cannot send a note to a third wallet in this build. See the trade-offs.
- A wallet address typed by the sender, in any phase. The phase 1 card is one string that the recipient copies (wallet and key together) and the sender pastes. It is used only if phase 2 misses its cut line.
- More than 15 live recipients on one deal at once. See section 3.

## Anti-goals

- Any design where a server or the sender holds a recipient's spend secret.
- Any lookup from a key to a wallet that the key's holder has not signed.
- Storing note keys in browser storage.

## Constraints

- Solidity 0.8.24, EVM `paris`, optimizer runs 200 (`contracts/foundry.toml`). QUSDC has 6 decimals. Gas uses EIP-1559.
- Testnet (1983) broadcasts are allowed for QA. Each mainnet (1990) transaction needs your exact approval.
- Pages and Railway deploys need your go-ahead.

## Facts checked on 2026-11-30

- A claim (`claimWithZKProof`) is made by a wallet that must hold a valid mandate for the leg (`_consumeNoteAndMandate` checks `msg.sender`). The claim also needs approvals of the claim digest from mandate holders (`approveTransfer`) that meet the leg threshold. So the claiming wallet must be one the creator granted.
- The payout address is part of the note's Poseidon commitment (`noteCommitment`). The claim proof checks it (`publicInputs[5]`). So the creator fixes the payout wallet when the split is made. That is why the sender must learn the wallet before the split.
- A split encrypts the recipient's note to the recipient's note key (ECDH, `ui/src/transfers/notes.ts`). Only the holder of that key can read the note's secret, so a third party cannot spend the note.
- Indexed fields: `MandateGranted(dealId, actor)`, `DealFunded(dealId, originator)`, and `EncryptedNoteCreated(dealId, legIndex, commitment)`. The encrypted note event does not index the recipient.
- Only the originator can call `grantMandate` and `revokeMandate`. `grantMandate` rejects a cap below the wallet's `spentAmount`, and rejects an expiry later than the deal's expiry.
- Approvals stop counting when the mandate is revoked, when it is granted again after a revoke or expiry, or when its `legMask` changes (`grantMandate`, lines 178-180; `revokeMandate`, lines 193-199). A cap change on an active mandate keeps earlier approvals.
- A leg lists at most 16 signers (`MAX_LEG_SIGNERS`, line 36). A wallet is listed when it first approves on that leg (`approveTransfer`, line 215; `_listLegSigner`, lines 530-541). A full leg gives a new signer the slot of a listed signer whose mandate no longer counts. If none does, the approval reverts with `TooManyLegSigners`. The creator takes one slot, so a deal holds 15 live recipients at once.
- A mandate alone cannot move funds. A leg-level claim (`claimToStealth`, `claimToStealthBySig`) needs a keccak commitment that includes a secret salt. Transfers-page notes use Poseidon commitments. Every other move needs a valid proof, which needs the note's secret.
- A split (`transferConfidentialNoteWithZKProof`) consumes its input with a spend amount of 0, so it does not change `spentAmount`. Claims add to it.
- `eth_getLogs` answers at most 10,000 blocks per request on both networks.
- One filter with an OR on the three event signatures returned exactly the same logs as three separate filters, on every chunk of both networks. Checked up to the heads at the time (testnet 10065001, mainnet 12281868), 38 requests in total.
- Block times: testnet about 4.3 s, mainnet about 3.6 s. Each network adds about two 10,000-block chunks per day.
- Deploy blocks: testnet vault 10029419, mainnet vault 12241611.
- The UI derives the note key from one signature (`ui/src/transfers/noteKey.ts`). The signed message includes the lowercase wallet address, so each wallet has its own key. The key lives in React state only. The code uses ethers `SigningKey`, which can sign a raw digest.
- A split encrypts both outputs: the recipient's note to the recipient's note key, the change note to the sender's own key.
- The Transfers page is the only place the app splits notes. The SDK's JoinSplit relay exists, but the API keeps it off (409).
- Hosted deals (from earlier research; the routes were not re-read for this version): the API creates each leg's salt (`api/src/crypto/stealth.ts`) and returns the envelope only to that leg's actor. Hosted legs put no encrypted note on chain. Actors claim on the leg page with an EIP-712 signature, and the API relays the claim.
- The sender builds the recipient's note and knows its spend secret until the recipient claims it. This is item 3 in `docs/handoffs/RESIDUAL-RISK-2026-11-28.md`.
- The API already runs a chain sync for vault events (`ChainSyncService`, table `chain_sync_checkpoints`).
- Vault addresses per network live in `ui/src/app/networks.ts`.

## Approaches

The question was how the app finds the recipient's wallet from their note key. The vault needs that wallet before the split.

1. **On-chain key registry, with a signature by the note key.** Chosen by you on 2026-11-30. The chain is the only source for the key-to-wallet lookup.
2. **Signed binding in the API.** Rejected. The recipient's key signs their wallet, and the API stores it. That gives up on-chain keys. Sends would depend on the API, and the API could hide a newer wallet and show an older one. It cannot forge a binding.
3. **One card, copied by the recipient and pasted by the sender.** Fallback only. The card holds the wallet and the key together, and nothing checks it on chain.

Also rejected:

- Paying into the note key's own address. The funds would land in an account the QIE Wallet cannot show, and each claim step would need QIE in that account.
- A typed wallet address next to the key. This is today's flow.

Scope: Transfers-page deals only. Chosen over also changing hosted, SDK, and MCP deals.

## Builder check answers (2026-11-30)

1. Wallet signing. Chosen: block on mismatch, and test at publish. Publishing signs twice and refuses if the signatures differ. A claim stops on any mismatch with the published key.
2. Scope. Chosen: Transfers page only. Hosted, SDK, and MCP claims stay on the leg page, unchanged.
3. RPC load. My call, see the RPC plan below.
4. Lookup. Chosen: on-chain registry keyed by the note key, signed by that key. You chose this after I explained that the wallet must come from the key.
5. Second builder check, on this version. Applied: the approval rule, the 15-recipient limit, the card wording, the check frequency, and the stale-key consequence. The mainnet fallback is open (see Phases).

## Design

### 1. Note key registry (new contract)

`contracts/src/NoteKeyRegistry.sol`. No owner, no upgrade path, no admin.

- `publish(bytes32 x, bytes32 y, uint8 v, bytes32 r, bytes32 s)`. The caller is the wallet that publishes. `(x, y)` is the note key's public point. The note key signs this digest, with no message prefix: `keccak256(abi.encodePacked("Charta note key registry v1", block.chainid, address(this), msg.sender))`. The contract checks that `ecrecover` returns the address of `(x, y)`, which is the low 20 bytes of `keccak256(x || y)`. A zero result fails.
- The stored key is the 33-byte compressed form: prefix `0x02` or `0x03` (by the parity of `y`), then `x`.
- A key maps to one wallet, and a wallet maps to one key. Publishing replaces both sides. The wallet's old key loses its mapping, and the key's old wallet loses its mapping.
- `walletOf(bytes publicKey) view returns (address)`. Zero when unset, or when the input is not 33 bytes.
- `noteKeyOf(address wallet) view returns (bytes)`. Empty when unset.
- Event: `NoteKeyPublished(address indexed wallet, bytes publicKey)`.
- Foundry tests: valid publish; wrong signer; a signature made for another wallet; a wrong chain id; zero or malformed signature; replacement on both sides; lookups for unknown keys and wallets; the event. One shared test vector (a fixed key, wallet, digest, and signature) is also used by the browser test.
- Deploy to testnet for QA. The mainnet deploy needs your exact approval. The address goes in `ui/src/app/networks.ts`.
- The chain is the source of truth. The browser reads `walletOf` and `noteKeyOf` with one call each.

### 2. Note key, publish, and the wallet check

- The key comes from one wallet signature, as today. It lives in memory only.
- Two-signature check: the app signs the note key message twice. If the two signatures differ, it refuses with "This wallet signs differently each time, so it cannot hold confidential notes." The check runs once per wallet per browser session, before the first publish or the first Transfers-page deal in that session. Creators recover notes from the same key, so the check covers their deals too. Claims do not run it. They derive the key with one signature.
- Publish: the browser signs the registry digest with the note key. No wallet prompt is needed for that step. The wallet then sends `publish`, which is one transaction with gas in QIE. After it confirms, `noteKeyOf(wallet)` must equal the key, or the app reports the failure.
- Claim connect: derive the key with one signature. If the chain shows a different key for this wallet, block claims and say so. If the wallet has no published key, offer to publish one. Notes sent to the published key stay unreadable while the derived key differs. The app says so. A fix would need the old message version, which this build does not keep. You chose the block on 2026-11-30.
- Supported wallets: your real-wallet retest (QIE Wallet, Keplr, Bitget, OKX) decides the list. Wallets that fail are listed as not supported.

### 3. Sender: send to a note key (creator only)

1. Refuse unless the connected wallet is the deal's creator and the deal has not expired. Message for others: "Only the deal's creator can send to a new wallet in this version."
2. From phase 2, the creator pastes the recipient's note key (`0x02…` or `0x03…`, 33 bytes). The app calls `walletOf(key)`. Phase 1 uses the card instead (see Phases).
3. Zero: block with "No wallet is published for this key. Ask the recipient to publish their key first." There is no sender-typed wallet field.
4. Otherwise show the wallet: "Send to 0x…, the wallet published for this key." The creator confirms before anything is sent.
5. Live recipient check. The app lists the deal's recipients from `MandateGranted` events and reads each one's mandate with `getMandate`. A recipient is live when its mandate is not revoked, its cap is above zero, and it has not expired. The creator is not counted. At 15 live recipients, the send is blocked with "This deal already has 15 live recipients. Revoke a recipient who has no unclaimed notes to free a slot." Each live recipient with no unclaimed note gets a Revoke action. A grant that never approved still counts, so the check can block earlier than the chain would. That is the safe side.
6. Grant a mandate to that wallet: `grantMandate(dealId, wallet, 1 << legIndex, cap, dealExpiry)`. The cap is `getMandate(dealId, wallet).spentAmount + getDeal(dealId).remainingBalance`. This keeps the cap at or above what the wallet already spent. It goes before the split, so the recipient can claim once the split confirms.
7. The existing split runs: approve the transfer, prove in the page, send the transfer. The recipient's output note has `stealthAddress = wallet`. Both encrypted outputs go on chain.
8. The plaintext handoff leaves the default path. The recipient finds the note on chain.

### 4. Recipient: find and claim

1. Scan from the deploy block to the head in 10,000-block chunks. One request per chunk: an OR filter on `DealFunded`, `MandateGranted`, and `EncryptedNoteCreated` for the vault address.
2. Try to decrypt each `EncryptedNoteCreated` with the note key. Keep a note only if its recomputed commitment equals the event's `commitment`.
3. Check on chain: `isCommitmentActive` is true and `isNullifierSpent` is false.
4. Read the mandate with `getMandate`. Show amount, deal, expiry, and mandate status. Without a valid mandate, show the reason and send nothing.
5. Claim with the existing withdraw path: approve the claim digest, then claim with the proof. The claiming wallet must be the wallet the mandate names. The recipient pays gas in QIE.

The mandate and approvals must be in place before the recipient approves. Approvals stop counting when the mandate is revoked, when it is granted again after a revoke or expiry, or when its `legMask` changes. A cap change on an active mandate keeps earlier approvals.

### 5. Creator recovery (Transfers-page deals made after this change)

For new deals, the creator's first note uses values derived from the private note key and the deal ID:

- `salt` = keccak256(domain string 1, private note key, dealId), shifted right by 8 bits.
- `secret` = keccak256(domain string 2, private note key, dealId), shifted right by 8 bits.

The shift keeps each value under the BN254 field size. The amount is `totalFunded` from `DealFunded`. The stealth address is the creator, on leg 0. The app recomputes the commitment and keeps the note only if `isCommitmentActive` is true. Change notes come from the scan in section 4, because they are encrypted to the sender's own key.

Deals made before this change keep random secrets. Their balance returns through `refundExpiredDeal` after expiry. The Transfers page says so.

The exact domain strings and a test vector are fixed in the build.

### 6. API event index (phase 3, first cut)

The existing chain sync stores vault events for hosted deals. Extend it to store `EncryptedNoteCreated`, and expose one public read endpoint that returns note events since a block cursor. It returns public chain data, so a request reveals nothing about the user. The browser still verifies each note on chain. If the API is down, the browser falls back to the RPC scan. The API never sees keys or plaintext notes.

### 7. Copy and docs

- Transfers page: in phase 1, the recipient copies one card (wallet and key), and the sender pastes it. In phase 2, the sender pastes one key, and the page says the wallet comes from the chain. Recipients see a publish step ("Publish your note key so people can send to you"). Replace "only the wallet that created the deal can move its notes" with the claim rule. Remove the plaintext handoff text. Add the pre-change notice.
- `ui/src/docs/content/concepts/public-vs-private.md`: output recipients become public at grant time. Amounts stay hidden. Claim payouts stay public.
- SDK and MCP docs: hosted deals claim on the leg page. The Transfers page covers Transfers-page deals.

## RPC plan (my call)

- One merged request per 10,000-block chunk (checked above).
- The key lookup is one `eth_call` per paste, through the same endpoint rotation. The live recipient check adds one `getMandate` call per recipient before each send.
- Scan on connect and on a refresh button. Results stay in memory for the session. A refresh scans only the blocks after the last scanned block.
- Retry with backoff on errors and rate limits. Rotate through the documented endpoints (testnet rpc1 to rpc5 and mainnet rpc1 to rpc5, per `docs/research/qie-environment.md`; testnet rpc6 did not respond).
- Cost today: 4 requests on testnet and 5 on mainnet for a full scan. The count grows by about two per day.
- Phase 3 replaces the scan with one API call.

## Trade-offs you accept

1. Once a key is published, anyone can see which wallet it belongs to. Today the wallet is visible at send time. The split amount stays hidden.
2. A published key shows that a wallet can receive confidential notes. A reader cannot tell which ciphertext belongs to which key.
3. The creator can revoke a mandate before the claim.
4. The recipient pays gas to publish a key (one transaction) and to claim (two transactions).
5. Each wallet has its own note key. Notes sent to an old key stay with that key. Deals made before this change cannot be recovered from the note key.
6. Whoever holds a note key can read the notes sent to it. Keep it as sensitive as a spend secret. It lives in the browser session only.
7. Each connect scans the chain. Public RPC limits are unknown, so the scan retries and rotates endpoints.
8. Only the creator can send to a new wallet. A recipient can claim but cannot pass a note on, because only the originator can grant mandates and the vault stays unchanged.
9. Until the recipient claims, the sender still knows the note's spend secret and could spend it first. This is item 3 in `docs/handoffs/RESIDUAL-RISK-2026-11-28.md`. The claim flow shortens the window but does not close it.
10. Wallets that sign differently each time are not supported for notes. They cannot publish a key or create a Transfers-page deal.
11. The first publish or Transfers-page deal in a browser session asks for two wallet signatures. A claim asks for one.
12. A key with no published wallet cannot receive. From phase 2, the sender is blocked until the recipient publishes.
13. A deal holds 15 live recipients at once (16 signer slots per leg, and the creator takes one). Revoking a finished recipient frees a slot.
14. If a wallet later derives a different key, claims stop for notes sent to the published key, as you chose on 2026-11-30. Those notes stay unreadable until the old key is derived again.

## My calls (override any you disagree with)

- The sender confirms the wallet shown for the key before anything is sent.
- From phase 2, a key with no published wallet blocks the send. No sender-typed wallet field in any phase.
- The recipient's page shows their wallet next to their key, so they can compare it with what the sender sees.
- Live recipient limit: 15 per deal, checked before each send. Revoke is offered only for recipients with no unclaimed note.
- Mandate cap = spent so far for that wallet plus the deal's remaining balance. Expiry = deal expiry. The contract rejects anything else.
- The mandate is granted before the split.
- The two-signature check runs once per wallet per browser session, before the first publish or Transfers-page deal in that session.
- The plaintext handoff leaves the default path.
- Pre-change deals: a notice on the Transfers page, and no recovery attempt.
- Sends are refused after the deal expires.
- At the phase 2 cut line, the phase 1 card stays on testnet without another decision. On mainnet, the card runs under option A (see Phases).
- The RPC plan above. Scan on connect with a refresh button. No background polling.

## Phases and cut lines

Build order: start the registry contract first, because the key-only sender flow waits on it. The claim path and discovery do not depend on it, so they can be built in parallel.

- Phase 1 (core), target 16:30 UTC: claim path, discovery, mandate at split, creator recovery for new deals. The recipient copies one card (wallet and key together) from their Charta page, and the sender pastes it. The card is not checked on chain. It is the fallback.
- Phase 2 (registry), target 18:00 UTC: the registry (contract, Foundry tests, testnet deploy), publish in the UI, the sender's key lookup with the card removed, the two-signature check, and the connect check. Cut line: if it does not pass by 19:00 UTC, the phase 1 card stays on testnet.
- Phase 3 (API), target 18:45 UTC: API event index, first cut. Without it, the RPC scan stays.
- 19:00 UTC: code freeze. Pages deploy after your go-ahead. Your real-wallet retest runs on this build.
- Mainnet: only after your exact approval of each transaction: the registry deploy, then one small QA deal of 0.01 QUSDC.
- Mainnet if the registry is not live at the freeze: option A, the recommended choice (you answered "just continue"). The phase 1 card runs on mainnet and is marked unverified. It is no less safe than today's two fields, which also come from a chat. Claims and recovery stay on. Rejected: B (sends paused on mainnet) and C (hold the Pages deploy, which also holds testnet).

## Tests

- Contracts: `forge test` with the pinned compiler. All existing suites must still pass. Registry tests as listed in section 1. Confirm the approval rule with a test before the sender UI relies on it (a cap change keeps earlier approvals; a revoke and a `legMask` change drop them). Add a test for the 16-signer limit if none exists.
- UI (vitest): key derivation vectors; the two-signature check (equal and different signatures, and once per session); the publish digest and signature (shared vector with the contract); the connect-time mismatch block; commitment recomputation; discovery with mocked logs (decrypt succeeds, decrypt fails, spent, expired, no mandate); the sender flow (unpublished key blocks; published key shows the wallet; creator-only; expired deal blocked); the live recipient count (15 blocks, a revoked recipient frees a slot, the creator is not counted); mandate arguments, including the cap formula; claim wiring; registry read (empty and set); chunk boundaries at 10,000 blocks; creator recovery with a test vector.
- API (phase 3): the existing 376 tests, plus event decoding and endpoint tests.
- Testnet QA with two wallets: the recipient publishes the key. The creator pastes only the key and sees the wallet. The creator funds a deal and sends to the recipient. The recipient connects, signs, sees the note, and claims. Check balances. The creator reloads and recovers its change note. A non-creator tries to send and sees the block message. A key with no published wallet is blocked. The 15-recipient block is tested with mocked events, not on testnet.
- Mainnet QA: one small deal, after approval.

## Left to the builder

- Module layout and names.
- Function names beyond the signatures in section 1. The signature rules and the digest in section 1 are fixed.
- The exact domain strings, fixed by the test vector.
- UI copy beyond the rules above.
- Whether to keep an import box for old plaintext handoffs (the JSON note the Transfers page copies today). My call: keep it only for notes made before this change. It stays off the default path.

## Approvals needed later

- Registry deploy: testnet allowed for QA. Mainnet needs your exact approval.
- Pages deploy: your go-ahead.
- Railway API deploy: your go-ahead, only if phase 3 ships.
- npm: none planned. SDK and MCP do not change.
- Each mainnet transaction: the exact list first.
