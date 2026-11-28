# Plan 3: Live write flows

Goal: from `/app`, an originator creates and funds a deal, an approver approves a transfer, an actor claims a payout, and any party reads a receipt. All signing happens in QIE Wallet. The page never holds a private key.

Facts from the code
- `POST /api/deals` returns `dealIdBytes32`, `dealSalt`, `dealRoot`, `commitments`, `legThresholds`, and the total. Nothing else exposes the commitments, so fund runs in the same session as create. A failed fund can be retried while the page stays open.
- Funding is two wallet transactions: QUSDC `approve(vault, total)`, then `createAndFundDeal(dealIdBytes32, dealSalt, dealRoot, total, expiresAt, commitments, legThresholds)`.
- `approveTransfer(dealId, legIndex, transferDigest)` is a direct vault call from an approver that holds a mandate. The digest comes from the party that built the transfer. The view lists known digests in `transferApprovals`.
- Claim: the actor signs an EIP-712 `Claim` (domain `ConfidentialDealVault`, version `1`, chain id, vault) over `dealId, legIndex, stealthAddress, amount, salt, actor, deadline`. The API relays it (`POST /api/deals/:id/relay-claim`, roles ORG_ADMIN or OPERATOR). The leg's `stealthEnvelope` supplies `stealthAddress` and `salt`. Claim payouts are public on chain.
- Receipt: `GET /api/deals/:id/receipt?legIndex=N`.

Tasks
1. `ChartaClient`: signed POST (body hash covers the exact bytes sent, optional idempotency key), `createDeal`, `relayClaim`, `getReceipt`.
2. `ui/src/chain/vault.ts`: `fundDeal`, `approveTransfer`, `signClaim` with injected contract and signer, so unit tests need no network.
3. UI panels in `/app`: network settings (chain id, vault, QUSDC), Create and fund (JSON editor with a template), Approve (button per transfer digest), Claim (button per actor leg), Receipt (JSON view). Each shows pending, success with tx hash, and readable errors.
4. Browser end to end on a local anvil with a fresh deployment and a local API: create, fund, approve, claim, receipt, with a stub wallet that signs with test keys.
5. Docs and residual-risk updates. No testnet or mainnet transaction without approval.
