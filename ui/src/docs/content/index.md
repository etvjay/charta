# Charta documentation

Charta coordinates multi-party B2B deals on one shared transaction on QIE. Each party reads only the legs and fields meant for them, approvers sign each transfer, and suppliers claim payouts to one-time addresses.

## Where to start

- **Concepts:** how a deal, a leg, a mandate, and an approval fit together, and what stays public.
- **Developers:** install the SDK and create your first deal on testnet, or run your own API.
- **Integrators:** the REST API, request signing, webhooks, and the MCP server for agents.

## For agents

An agent can read the skill file at `/SKILL.md` (also `skills/charta/SKILL.md` in the repository). It lists the install steps, the onboarding steps, and the safety rules.

## Status

- Charta contracts are deployed and verified on QIE Mainnet (chain 1990, vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`) and on QIE Testnet (chain 1983). A live mainnet deal has run end to end (fund, approve, relayed claim, receipt). See the mainnet record in the repository.
- Scoped views are access control in the API. They are not cryptography.
- The SDK (`charta-sdk`), the MCP server (`charta-mcp-server`) and the API (`charta-api`) are on npm.
- A hosted web app runs at charta.pages.dev, with a hosted API for testnet and one for mainnet. Wallet-only login, no API key. The hosted APIs are run by the Charta project, so its operator can read the deal fields it stores.
