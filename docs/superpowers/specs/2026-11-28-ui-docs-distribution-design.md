# Charta UI, docs, and distribution design

Date: 2026-11-28. Status: draft for approval. Nothing in ui/ has been changed.

## Intent
Replace the static mock in ui/ with a real product site, live app, and docs that make Charta's point visible: one deal, a different scoped view per role. Judges and developers should understand it in seconds, run it in minutes, and install the SDK from npm.

## Goals
- Marketing site that mirrors the layout and feel of the Brickwise reference, with Charta's own identity.
- Live app with four working flows on testnet 1983: scoped view per role, create and fund a deal, approve a transfer, claim payout and download a receipt.
- Docs that share the site shell (nav, card canvas, footer), in the style of docs.genlayer.com and docs.base.org.
- npm packages: SDK, MCP server, and a CLI that runs the API.
- Private transfers (JoinSplit) for every API deal.

## Non-goals and anti-goals
- No fake numbers. Stats are real (tests, verifiers, decimals), never customer counts.
- No claims the contracts do not support. Claim payouts stay described as public. The honesty boundary in PRODUCT.md section 2a stays on the site.
- No newsletter, no email collection.
- No mainnet writes from the app until the owner approves mainnet.
- No secrets in the browser bundle. API keys are pasted at runtime and kept in memory only.

## Look
- Canvas: off-white page inside a rounded white card on a light gray frame. Hero with a role picker (Originator, Supplier, Auditor) that live-swaps a floating deal card.
- Type: light, tight sans for headlines (Inter Tight), serif in the footer band (Instrument Serif), mono for hashes and code.
- Color: neutral base, near-black pill buttons, one warm orange accent for labels. QIE pink-to-periwinkle gradient (#ff4d9a, #ff8ec4, #7f9dff) only on QIE-related words (QIE, QUSDC, chain badges). QIE dark is #07060c.
- Sections: hero, real stats strip, "why Charta" bento cards (scoped views, per-transfer approvals, stealth payouts, receipts), how it works, developer strip with npm install, closing band.
- Footer: dark photographic closing band with serif headline and two pills, near-black body with logo tile, link columns (Product, Developers, Resources, Legal, Socials), a "Start building" npm box instead of a newsletter, copyright and legal links, and a giant "Charta" wordmark cropped at the bottom with a white-to-transparent fade.
- Motion: subtle and purposeful. Hover and press states, smooth card swap, light scroll fade-ins, honors prefers-reduced-motion.

## Docs
- Same shell as the site. Left sidebar, search, right "on this page" rail, tabbed code blocks, a copyable "connect your agent" box and llms.txt (as docs.base.org does), and short landing cards for Concepts, Developers, and Integrators (as docs.genlayer.com does).
- Judge-ready core first: concepts, quickstart, what is public on chain, API reference, SDK, MCP. Guides and tutorials after the deadline.

## App
- Wallet: QIE Wallet through EIP-6963, existing helper in ui/src/wallet.
- API: local API with a seeded testnet deal first, hosting later. CORS allowlist is set for the dev origin.
- Flows write through QIE Wallet (fund, approve) or the API with a pasted key (view, receipt). Every write shows its transaction hash and waits for confirmation.

## Private transfers
- Decision: make API deals JoinSplit-compatible (Poseidon leg commitments).
- Open risk: the vault's existing claim paths check keccak commitments. A design spike must show what changes in the API, circuits inputs, and vault before any commitment is made to this. If it needs a contract change, the owner approves it first because the current testnet deployment is immutable.
- The 79 MB proving key is not in git and needs hosting for browser proofs.

## Distribution
- Publish SDK, MCP, and an API runner CLI to npm. Needs the owner's npm login and package scope. No publish runs without explicit approval.
- Hosting is decided after the local app works.

## Approaches considered
1. Honest refresh only (static). Rejected by the owner.
2. Refresh plus live read-only. Rejected by the owner.
3. Live read and write. Chosen.

## Left to the builder
Component library choice, exact copy, icon set, and test setup for the UI.
