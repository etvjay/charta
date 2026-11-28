# Security hardening, trusted setup, and privacy plan

Date: 2026-11-28. Branch: master. Local commits only, no pushes. Mainnet 1990 deployment stays blocked until the deployer holds QIE.

## Goals
1. Fix the 13 audit findings.
2. Take the single-operator trusted setup off the live path.
3. Run the API on Postgres when DATABASE_URL is set.
4. Document the real leakage profile and trim redundant leakage.

## Decisions
- Verifiers are immutable constructor arguments. No admin role (finding 2).
- dealId = keccak256(abi.encode(msg.sender, dealSalt)) (finding 4).
- An approval counts only while its mandate is live and unchanged since the approval. Revoke and expiry invalidate it. A cap change does not (finding 5).
- Webhooks: https on port 443 only, every resolved address must be public, the connection is pinned to the validated address, redirects are refused, and secrets are encrypted at rest with AES-256-GCM (finding 7).
- The auth challenge includes the SHA-256 of the raw request body (finding 8).
- Auth nonces expire with their signed timestamp window, not with insert time (finding 9).
- Chain sync reads only blocks at least CONFIRMATIONS deep, checks block-hash continuity, and never overlaps polls (finding 10).
- CORS allowlist, security headers, trustProxy off by default, DB-backed rate limiter (finding 11).
- x402 payments are reserved before the work runs and released on failure (finding 12).
- The relayer simulates each call before sending, caps gas per transaction and per UTC day, and stops when its balance is low (finding 13).
- Trusted-setup route: PLONK over the public PSE Perpetual Powers of Tau (`ppot_0080_15.ptau`). Chosen by the user.

## Workstreams
- A. Contracts (findings 2, 4, 5). Then the chosen ZK route, including encrypted-note binding (finding 6).
- B. API data layer: async DbClient for SQLite and Postgres, migrations, DB-backed rate limiter. Prerequisite for C.
- C. API security fixes (findings 7 to 13).
- D. SDK, MCP, and scripts: body-hash signing, dealId derivation, new proof format.
- E. Leakage: trim redundant event fields, log-scan test over a full deal lifecycle, documented profile.
- F. Hygiene: untrack api/node_modules, MIT LICENSE matching the SPDX headers, README and PRODUCT wording.
- G. Integration: redeploy to Testnet 1983, run live E2E, red-team review, handoff note.

## Acceptance
- forge test, api and sdk and mcp test, typecheck, and build all pass.
- The api suite passes on SQLite and on Postgres.
- The live Testnet 1983 flow passes against the redeployed contracts.
- Each finding has a test that fails before its fix and passes after.
- Residual risks are listed in docs/handoffs.

## Status (2026-11-28)

Local commits only; nothing pushed. Mainnet 1990 stays blocked (the deployer holds 0 QIE).

Workstreams:
- A. Contracts: done. Approvals are per transfer (`approveTransfer`, digests from `joinSplitApprovalDigest` and `claimApprovalDigest`). `approveLeg`, `LegApproved`, `transferConfidentialNote`, `ConfidentialNoteCreated`, and `getLegApprovalCount` are removed. Verifiers are immutable constructor arguments with no setters. `dealId` is derived from `msg.sender`. Proofs are PLONK. The JoinSplit digest binds `notesHash`. `forge test`: 73/73 (70 unit, 3 invariant).
- B. API data layer: done. `DbClient` is async on SQLite and PostgreSQL. `npm run test:pg` (embedded PostgreSQL): 363/363.
- C. API security (findings 7 to 13): done, with regression tests. SQLite suite: 356/356.
- D. SDK, MCP, scripts: done. SDK 18/18 and MCP 5/5, with typecheck and build exit 0. Live scripts updated and run on Testnet 1983.
- E. Leakage: the profile is in README.md and PRODUCT.md ("What is public"). The log-scan test over a full lifecycle is in the API suite and passes.
- F. Hygiene: LICENSE is MIT. The two generated PLONK verifiers are GPL-3.0 (SPDX headers kept). The `ws` override is applied. `npm audit --omit=dev --audit-level=moderate` on `api/` reports 15 low advisories, all in the ethers v5 chain, and none at moderate or higher. `api/node_modules` is untracked in the hygiene commit.
- G. Integration: Testnet 1983 redeployed on 2026-11-28 (second redeploy), and the four live flows pass on it. Blockscout verification: approved 2026-11-28, blocked until the explorer indexes the creation blocks (`10029418`, `10029419`). Mainnet 1990: blocked.

Trusted setup: PLONK keys come from the public PSE Perpetual Powers of Tau (`ppot_0080_15.ptau`, sha256 `4a8eb5a7...c272f3d`). snarkjs transcript verification passed (`Powers of Tau Ok!`, exit 0).

Open items:
1. Mainnet 1990 deployment and Blockscout verification: blocked until the deployer holds QIE on 1990.
2. Blockscout verification of the 1983 redeploy: approved 2026-11-28, blocked until the explorer indexes the creation blocks (`10029418`, `10029419`).
3. `ui/` is not updated. It still shows M-of-N wording, uses static mock data, and does not call the API or the vault. It is off limits under the "do not touch ui" rule.
4. Residual risks and open decisions: `docs/handoffs/RESIDUAL-RISK-2026-11-28.md`.
5. Per-finding red-green evidence is not recorded in this document. The regression tests are in `api/test` and `contracts/test`.
