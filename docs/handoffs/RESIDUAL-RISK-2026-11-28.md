# Residual Risks and Open Decisions, 2026-11-28

Status: local commits only; nothing pushed. This record lists what remains open after the 2026-11-28 security hardening, trusted-setup, Postgres, and Testnet 1983 redeploy work. Read it with [`AGENT-HANDOFF.md`](AGENT-HANDOFF.md), [`TESTNET-1983-REDEPLOY-2026-11-28-2.md`](TESTNET-1983-REDEPLOY-2026-11-28-2.md), and [`docs/superpowers/plans/2026-11-28-security-hardening.md`](../superpowers/plans/2026-11-28-security-hardening.md).

**Update, 2026-11-30.** The branch is on `origin/master` at `1231bdb`. Open decisions 1 and 5 to 8 are settled (section 5). Later mainnet runs are recorded in [`MAINNET-1990-E2E-2026-11-29.md`](MAINNET-1990-E2E-2026-11-29.md), [`MAINNET-1990-E2E-2026-11-30.md`](MAINNET-1990-E2E-2026-11-30.md), and [`MAINNET-1990-QA-2026-11-30.md`](MAINNET-1990-QA-2026-11-30.md). Statements about mainnet and the UI in the body describe the 2026-11-28 state.

*Accepted* items are design limits that are disclosed, not fixed. *Deferred* items are planned work that is not in this release. The limits that users see are listed in [`README.md`](../../README.md) under "Known limits"; this record does not repeat them.

## 1. Trust and cryptography
- **Trusted setup.** PLONK keys come from the public PSE Perpetual Powers of Tau, `ppot_0080_15.ptau` (sha256 `4a8eb5a754ed4710d6ad603c2e1a89c72325a448e4474f8694d2c71c7c272f3d`). The snarkjs transcript check passed. Trust now rests on that public ceremony. PLONK needs no circuit-specific ceremony.
- **Spend authority is not bound to an owner-held secret (accepted; deferred).** The JoinSplit and claim circuits take `inSecret` and `stealthSecret` as free witnesses. Nothing on-chain ties a note to a key that only its recipient holds, so whoever knows a note's opening can spend it. Fixing this needs new circuits, which are planned after the deadline.
- **Approvers see only a transfer digest.** An approver who must check amounts needs the openings from the party that built the transfer, shared off chain. Approve only the exact transfer you checked.
- **Claim payouts are public.** The amount and the stealth destination appear in the ERC-20 `Transfer` log and in `ConfidentialReceiptAnchored`. Only the JoinSplit hides amounts and output recipients.
- **Demo JoinSplit values are fixed.** `scripts/testnet-joinsplit-e2e.mjs` sets `inSecret` to a constant (`555666777888n`). These values are for demos only. Do not reuse them.

## 2. Contracts
- **Immutable verifiers.** The vault has no setters. A verifier bug needs a new vault deployment and a migration of deals.
- **Signer slots.** A leg holds up to 16 live signers across all its transfers (`MAX_LEG_SIGNERS`). A slot frees when its signer's mandate is revoked, expires, or stops covering the leg. When all 16 slots are live, a new signer is rejected (`TooManyLegSigners`). Re-granting a mandate after a revoke or expiry invalidates that signer's earlier approvals.
- **Compiler and lint output.** The snarkjs verifiers emit unused-parameter warnings, as the README notes. `forge lint` flags `block.timestamp` comparisons (expected for expiries) and an `incorrect-shift` note on `1 << legIndex`. A scratch test showed that the shift gives the right bit for leg 9 and leg 200, so the note is not a bug.

## 3. API and data
- **PostgreSQL coverage.** `npm run test:pg` passes the full suite (363/363) on embedded PostgreSQL 17. That server is for development and tests. It is not a managed production database, and no production sizing or failover test has been run. `embedded-postgres` is a beta dev dependency.
- **Multi-process races (accepted).** Two API processes polling the same deal can race in `refreshLegState`. The chain-poll busy flag is per process. Until this is fixed, run one API process per database.
- **Chain reads.** Each poll reads the vault for every leg of every funded or partly settled deal, and for each transfer's approval count. The reads are not batched, so each poll makes many RPC calls.
- **Relay precheck (accepted).** The relayer simulates a call before it sends it. A narrow race remains between the check and the send. Per-actor relay budgets are deferred.
- **QIE ID verification.** Verify keeps the first verification time (`COALESCE`), so a repeated or concurrent verify call does not move it. Only addresses in `QIE_VERIFIER_ADDRESSES` can verify. The route writes a `BUSINESS_VERIFIED` audit row after each successful verify. Refused attempts (wrong caller or self-verify) are not audited.
- **Webhook cap and DNS timeout.** The cap of 10 active webhooks per owner (`MAX_ACTIVE_WEBHOOKS_PER_OWNER`) and the 3-second DNS lookup timeout (`DNS_LOOKUP_TIMEOUT_MS`) are enforced in code. The SQLite and Postgres runs both cover them.
- **x402.** The shipped server builds no x402 config, so `/api/x402/deals` returns 503. The route is tested but not live. Payment reservations depend on the server clock. The protocol now binds the resource to the request body (URL plus body SHA-256) and requires a payer signature, so clients must update.
- **`TRUST_PROXY`.** Off by default. When set, use an explicit allowlist of proxy addresses.
- **QIEDEX.** An upstream timeout after 5 seconds returns 503. The quote response no longer includes `tokenIn` or `tokenOut`.
- **Relayer estimate errors.** A reverting estimate returns 422. Other estimate failures return 503.
- **Dependencies.** `npm audit --omit=dev --audit-level=moderate` on `api/` reports 15 low advisories, all in the ethers v5 chain, circomlibjs, and elliptic. None are moderate or higher. That run covers the production tree only, not dev tools such as vitest.
- **Client-facing changes (breaking):**
  - A leg whose `actorQieId` is unregistered or unverified returns `400`, on both the JSON and pain.001 routes. On x402 the payer gets only `400 Invalid deal legs`, and the payment is released.
  - A QIE ID establishment race returns `409`. Self-verification returns `403`.
  - Deals are capped at 255 legs. A pain.001 file with more legs returns `400`.
  - The x402 protocol changed (see above). The QIEDEX quote shape changed. Relayer estimate failures now return 503 or 422, as above.
  - `dist/` must be rebuilt after pulling.

## 4. Testnet and operations
- **Blockscout.** The second 2026-11-28 redeploy is not verified on Blockscout, and no sources are published. The user approved verification on 2026-11-28. The explorer does not yet index its creation blocks (`10029418`, `10029419`), and it also lacks the first deployment's block (`10027510`). Retry once the explorer indexes them.
- **Live script timing.** The API applies only blocks at least `CHAIN_CONFIRMATIONS` deep (default 12). The TypeScript rehearsals in `api/scripts/` wait for that depth. `scripts/testnet-e2e.mjs` and `scripts/testnet-joinsplit-e2e.mjs` do not, so a read right after a funding transaction can miss it. Both passed live on 2026-11-28.
- **Superseded deployments.** Data on the 2026-11-26 deployments and on the first 2026-11-28 deployment does not carry over. Re-verify any payout recorded there against the current vault.
- **Mainnet `1990`.** Deployed and Blockscout-verified on 2026-11-28 (see `MAINNET-1990-DEPLOY-2026-11-28.md`). The verifiers are immutable, so a flaw means a redeploy. No live mainnet deal has run yet. Ask before any further mainnet transaction.
- **UI (`ui/`).** A site, docs shell, and the `/app` page. `/app` calls the API (wallet-signed requests, API key held in page memory and never stored) and sends vault transactions from the user wallet: fund, grant mandate, approve transfer, and the signed claim the API relays. The write flows were verified end to end on a local anvil (chain id 1983) with a stub wallet that forwards to anvil. They have not been run in the real QIE Wallet, on testnet, or on mainnet. Fund runs in the same session as create, because only the create response carries the commitments, so a closed tab before funding loses them (the draft stays on the API). The originator must grant a mandate to the claiming actor as well as to approvers, or the claim reverts. The approver needs the transfer digest from the party that built the transfer. The API must list the UI origin in `CORS_ALLOWED_ORIGINS`. The SDK and MCP server are not published to npm yet (the name `charta-sdk` is unregistered). A static host needs a rewrite-to-index rule. The docs route is not code-split, so the bundle is over 500 kB.
- **Not addressed in this work:** Dockerfile and CI configuration (the repo has neither), and hosting of the live demo.
- **SDK and MCP on npm.** This work did not publish either package.
- **Demo output.** `scripts/demo-e2e.mjs` runs `forge script --broadcast`, which writes to `contracts/broadcast/`. That folder is gitignored.

## 5. Open decisions
1. **Live mainnet deal.** Done on 2026-11-29 (two runs) and 2026-11-30 (hosted deal round and UI QA). Ask before any further mainnet transaction.
2. **Blockscout verification of the 1983 redeploy.** Approved on 2026-11-28. Blocked until the explorer indexes the creation blocks (`10029418`, `10029419`).
3. **Owner-held secret for spends.** Needs new circuits. Deferred until after the deadline.
4. **Poseidon commitments for API legs.** Would let the JoinSplit relay work for API-created deals. Not started.
5. **JoinSplit relay for API-created deals.** Off (409). Confirmed on 2026-11-30: keep it off.
6. **QIEDEX network errors.** Upstream timeouts return 503. Confirmed on 2026-11-30.
7. **Refused verify attempts.** They are not audited. Decided on 2026-11-30: keep them unlogged, with no code change.
8. **x402.** Off for launch, as decided on 2026-11-28 and confirmed on 2026-11-30. The shipped server does not enable it, so `/api/x402/deals` returns 503.


## Wallet-only authentication (opt-in)

With `ALLOW_WALLET_ONLY_AUTH=true`, a request with no `x-api-key` header is accepted when the wallet signature over the request is valid. The caller becomes a limited OPERATOR with the synthetic QIE ID `wallet:<address>`. It cannot issue API keys, register webhooks, or verify QIE IDs, and it never counts as a verified QIE ID for KYC-gated deals. Any wallet can therefore create deals and use the relayer, limited only by the per-IP and per-wallet rate limits. A key that is sent is always checked, with no fallback. Keep this off for any deployment that must restrict who can create deals.


## Confidential transfers page

The page proves in the browser and sends `transferConfidentialNoteWithZKProof` from the deal creator's wallet, who must hold a mandate on the leg (the page grants one to the creator). Limits: (1) the deal total is public at funding; (2) only the creator can move notes; (3) the sender chooses the recipient note's spend secret and delivers it inside the encrypted note, so the sender can also spend it until a re-split; (4) notes exist only in page memory and in the on-chain encrypted events, so a lost note key means unreadable notes; (5) the note key comes from a wallet signature and assumes the wallet signs deterministically; (6) withdrawing a note to tokens uses an in-browser claim proof and makes the amount and note address public; the creator needs a mandate for at least that amount. Verified on a local chain with a real proof checked by the deployed PLONK verifier; not run on testnet or mainnet.

## `elliptic` npm audit advisory in `api` (checked 2026-12-01)

`npm audit` in `api/` reports `elliptic` (GHSA-848j-6mx2-7j84, a risky ECDSA implementation). It is not fixed upstream and no safe override exists, and no runtime path uses it for signing or verifying.

Evidence:
- The only route to it is `circomlibjs@0.1.7` -> `ethers@5.8.0` -> `@ethersproject/signing-key@5.8.0` -> `elliptic@6.6.1` (`npm ls elliptic`). The API's own `ethers` is v6 (6.17.0), which signs and verifies with `@noble/curves`, not `elliptic`.
- `grep -rn "circomlibjs\|elliptic" api/src api/test api/scripts api/bin sdk/src mcp/src ui/src` finds no import in `api/src`. The API's `verifyMessage` calls (`auth/dualFactorAuth.ts`, `middleware/x402.ts`) come from ethers v6. `circomlibjs` is used only for Poseidon hashing in the root `scripts/*e2e*.mjs` demos and in `ui/src/transfers/notes.test.ts` (a Poseidon test vector). Poseidon does no ECDSA.
- `6.6.1` is the latest `elliptic` release. `npm audit fix --force` proposes `circomlibjs@0.0.8`, a breaking downgrade, so it was not applied, and an `overrides` pin has no fixed version to point at.

Residual risk: none on a secret-bearing path today. If a future change makes the API import `circomlibjs` (or ethers v5) and sign with it, this needs another look. Moving `circomlibjs` to `devDependencies` would drop it from the production install, but the demo scripts resolve it from there, so that was left alone.
