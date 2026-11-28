# Charta documentation

Charta coordinates multi-party B2B deals on one shared transaction on QIE. Each party reads only the legs and fields meant for them, approvers sign each transfer, and suppliers claim payouts to one-time addresses.

## Where to start

- **Concepts:** how a deal, a leg, a mandate, and an approval fit together, and what stays public.
- **Developers:** run the API locally and create your first deal with the SDK.
- **Integrators:** the REST API, request signing, webhooks, and the MCP server for agents.

## Status

- Charta contracts are deployed and verified on QIE Mainnet (chain 1990, vault `0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f`) and on QIE Testnet (chain 1983). No live mainnet deal has run yet.
- Scoped views are access control in the API. They are not cryptography.
- The SDK and MCP server are not published to npm yet. Build them from the repository for now.
