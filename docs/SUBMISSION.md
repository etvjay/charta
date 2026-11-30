# Charta submission notes

Hackathon deadline: 23:59 CET, 30 Nov 2026 (22:59 UTC).

## Links

- App and docs: https://charta.pages.dev
- Agent skill: https://charta.pages.dev/SKILL.md
- Code: https://github.com/etvjay/charta (private; the owner decided to keep it private)
- npm, published: `charta-sdk` 0.1.3, `charta-mcp-server` 0.1.4, `charta-api` 0.1.4
- Mainnet records with transaction hashes: `docs/handoffs/MAINNET-1990-E2E-2026-11-29.md` (2026-11-29 runs), `docs/handoffs/MAINNET-1990-E2E-2026-11-30.md` (hosted deal round), `docs/handoffs/MAINNET-1990-QA-2026-11-30.md` (hosted UI QA), and `docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md` (recipient claims on both chains)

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
- The MCP server uses mainnet when `CHARTA_NETWORK=mainnet` is set (published in `charta-mcp-server` 0.1.4).
- A 0.02 QUSDC payout from the 2026-11-29 mainnet run, at stealth address `0x5A76aF8748E0fc1F96c368DB346Bb742A8f013Ea`, cannot be claimed. Its supplier key is lost, so the funds stay there.

## Recipient claims on mainnet

The recipient flow was run end to end on QIE Mainnet on 2026-11-30 against the hosted app, with two wallets and no card. The creator funded a deal and sent by note key only, the recipient published its key to the on-chain registry and claimed, and the creator recovered its change note after a reload. 25 checks, 0 failures, 12 transactions all with receipt status 1, and the transactions were decoded from the chain rather than taken from the harness output. It is the first mainnet registry publish and the first mainnet recipient claim. The record is `docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md`.

One earlier mainnet attempt failed on a slow chain scan rather than on a wrong answer. The read helper now asks every RPC endpoint at once, which took the same scan from 108.8 seconds down to 9.8 seconds. The details are in the same record.

## Final checklist

- [x] Tests pass on 2026-11-30: contracts 87, API 387, UI 396, SDK 22, MCP 5, `tsc` clean
- [x] Testnet and mainnet end-to-end runs pass on the hosted services
- [x] The recipient claim flow passes on testnet and on mainnet, verified against the chain
- [x] Local paths scrubbed from tracked files (commits `180bb36` and `7043058`)
- [x] Repo stays private (owner decision)
- [x] npm packages published: `charta-sdk` 0.1.3, `charta-mcp-server` 0.1.4, `charta-api` 0.1.4
- [ ] Revoke the npm token used for those releases (owner action; never reuse it)
- [x] Push the local commits to origin (done: `origin/master` at `447b32c`; each later push needs owner approval)
- [ ] Send the two QIE team messages (drafted; the owner sends them)
- [ ] Test with the real QIE Wallet, then Keplr, Bitget, and OKX
- [ ] Record the demo video (deferred)
- [ ] Submit before 22:59 UTC, 30 Nov 2026
