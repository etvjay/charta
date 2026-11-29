# Wallet browsers warn about charta.pages.dev

Bitget, Keplr and OKX in-app browsers show a phishing warning for https://charta.pages.dev. Chrome on mobile does not. I could not see the exact wording or reproduce it from the server, so the cause below is inferred, not confirmed.

## Likely cause

Wallet browsers rely on dApp scanners (Blockaid is the common one) and their own lists. Public reports show the same pattern: a new site on a shared `*.pages.dev` address that asks for a wallet connection and signatures gets "signs of phishing or wallet-draining activity" with no code at fault. The address has no history and nobody has vouched for it.

Two things in our app may add weight, and neither is confirmed:
- The API login signs a machine-looking string (`QIE-DEAL-API:GET:/api/...:timestamp:nonce:hash`) on every request. Wallets show it as an opaque blob.
- Funding a deal asks for a token approval to the vault.

## What fixes it

1. **Custom domain** (best). A domain we own can be verified with a DNS TXT record, which Blockaid's "verify a project" flow accepts, and it carries its own reputation. It cannot be done on `pages.dev`. Cloudflare Pages attaches a custom domain in one step.
2. **Report the false positive** with the owner's contact details. It needs the project owner, so I did not send it:
   - Blockaid: https://report.blockaid.io/ (report a false positive, and verify a project)
   - MetaMask: https://blockaid-false-positive-portal.metamask.io/
   - Bitget, OKX and Keplr: use the dApp or security contact in each wallet's help centre, with the same text.
3. **Optional code change.** Replace the per-request opaque signature with a readable, domain-bound message (it needs server support and keeps the old format working for existing SDK clients).

## Text to paste into a report

> Charta (https://charta.pages.dev) is an open-source (MIT) confidential deal settlement app on QIE Network (chain 1990 mainnet, 1983 testnet), built for the QIE hackathon. Code: https://github.com/etvjay/charta. Users connect a wallet and sign plain messages. The app never asks for a seed phrase or private key and never requests unlimited token approvals; it approves only the deal amount to the Charta vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f` (Blockscout-verified source). Security contact: https://charta.pages.dev/.well-known/security.txt. Please remove the phishing flag for charta.pages.dev.

The approval claim is accurate: `ui/src/chain/vault.ts` approves exactly the deal total.
