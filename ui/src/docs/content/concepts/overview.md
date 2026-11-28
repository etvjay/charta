# Overview

## One deal sheet, one transaction

A deal is one canonical deal sheet. The originator funds it once in QUSDC (6 decimals) into the `ConfidentialDealVault` contract. The vault stores a Merkle root of the sheet and one opaque commitment per leg.

## Legs and scoped views

A deal has between 1 and 255 legs. Each leg names an actor (the party who gets paid), optional observers, and approvers. `GET /api/deals/:id/view` returns only the legs where the caller is the originator, an actor, an approver, or an observer. Fields marked redacted for the caller's role are removed.

## Mandates and per-transfer approvals

A mandate binds a signer to a deal, a leg bitmask, a cap, and an expiry. It can be revoked at any time before settlement.

Approvals are per transfer. An approver calls `approveTransfer(dealId, legIndex, transferDigest)` for one exact transfer. A signer approves a digest once. A leg accepts at most 16 distinct signers across all of its transfers. Revoking a mandate invalidates that signer's earlier approvals, and so does re-granting it after a revoke or expiry.

## Stealth payouts

A supplier claims to a fresh one-time stealth address derived from their public keys and an ephemeral key. This breaks the link between the payout and their public `.qie` address. The amount and the destination are still public. See [What is public](/docs/concepts/public-vs-private).

## Receipts

Each party can fetch a verifiable receipt for the legs it may see. A receipt holds a Merkle inclusion proof and the on-chain transaction details, and it exports as JSON or ISO 20022 `camt.054` XML.

## Components

- **Contracts:** `ConfidentialDealVault` and two immutable PLONK verifiers. The vault has no setter functions, so a verifier cannot be swapped after deployment.
- **API:** a Fastify service that authenticates callers, stores deal terms, and builds scoped views and receipts.
- **SDK and MCP server:** a TypeScript client and a tool server for AI agents.
