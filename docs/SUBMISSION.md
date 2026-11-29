# Charta submission notes

Hackathon deadline: 23:59 CET, 30 Nov 2026.

## Links

- App and docs: https://charta.pages.dev
- Agent skill: https://charta.pages.dev/SKILL.md
- Code: https://github.com/etvjay/charta (private until the owner decides to publish)
- npm: `charta-sdk`, `charta-mcp-server`, `charta-api`
- Mainnet record with transaction hashes: `docs/handoffs/MAINNET-1990-E2E-2026-11-29.md`

## Three-minute demo

1. Open https://charta.pages.dev, connect a wallet, and show that no key or URL is asked for.
2. Transfers page on Mainnet: fund a small amount, split a note, and withdraw. The split proof takes about 45 seconds, so say what the proof hides while it runs.
3. Business page: register a QIE ID with one signature. Show that the API key button stays disabled until a verifier verifies the ID, then show the key appear once.
4. From a terminal, run `scripts/hosted-deal-e2e.mjs` (testnet is cheaper) and narrate the stages: create deal, supplier decrypts its own leg, an outsider gets 404, fund, approve, relayed claim, SETTLED, receipt.
5. Show `/SKILL.md` and the MCP server so an agent can run the same flow.

## Honest limits to state

- The hosted API operator can read the deal fields the API stores. It cannot move funds.
- Claim payouts are public on chain. The shielded pool is post-deadline roadmap.
- The real QIE Wallet was not tested; the e2e runs used a local signer.
- The published MCP server targets testnet; mainnet needs `CHARTA_API_URL`.

## Final checklist

- [x] API 368, SDK 22, MCP 5, UI 141 tests pass
- [x] Testnet and mainnet end-to-end runs pass on the hosted services
- [ ] Push to origin and decide on publishing the repo (scrub local keystore paths first)
- [ ] Test with the real QIE Wallet
- [ ] Release SDK 0.1.2, MCP 0.1.3, API 0.1.2 (needs an npm token)
- [ ] Record the demo video
- [ ] Submit before the deadline
