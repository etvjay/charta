# API reference

The API serves its own spec at `/openapi.json` and a browsable page at `/docs`.


## Wallet sessions

On an API that allows wallet-only login, a wallet can sign once and then call the API without signing each request. Send `POST /api/auth/session` with the normal signed headers and no API key. The response is `{ token, expiresAt }` (one hour). Send the token as the `x-session-token` header instead of the signature headers. The token only works for the wallet that made it, never with an API key, and not on the key, QIE ID and session routes, which always need a fresh signature. If the API answers 401 with "Invalid or expired session", start a new session. The web app signs each request and does not use sessions, so switching between Testnet and Mainnet always asks for a signature on the right network. Clients can opt in. Set `SESSION_SECRET` on your own API so sessions survive a restart.

## Authentication

Every authenticated request sends `x-wallet-address`, `x-wallet-signature`, `x-auth-timestamp`, and `x-auth-nonce`. It also sends `x-api-key` when you have a key. An API started with `ALLOW_WALLET_ONLY_AUTH=true` (the hosted one is) accepts a signature with no key and treats the caller as a limited user. That user can register its own QIE ID and, once a verifier has verified it, create API keys for itself. It cannot register webhooks or verify QIE IDs unless its wallet is a listed verifier. See "Onboard a business". The SDK sets all of this.

## Request signing

If you sign requests yourself:

1. Hash the exact body bytes you will send. `bodySha256` is the lowercase hex SHA-256 of those bytes. With no body, use the SHA-256 of the empty string.
2. Build the readable message: lines `Charta API request`, `This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.`, an empty line, then `Wallet: <lowercase address>`, `Request: <METHOD> <pathWithQuery>`, `Time: <timestamp>`, `Nonce: <nonce>` and `Body SHA-256: <bodySha256>`, joined with newlines. `METHOD` is uppercase. The older `QIE-DEAL-API:${METHOD}:${pathWithQuery}:${timestamp}:${nonce}:${bodySha256}` message is still accepted.
3. Sign it with EIP-191 `personal_sign` and send the same body bytes.

Changing the body, path, query, or method after signing invalidates the request.

## Endpoints

| Area | Endpoint | Description |
|---|---|---|
| Health | `GET /health` | Service health |
| QIE ID | `POST /api/orgs/establish` | Bind a `.qie` business profile to the caller wallet |
| QIE ID | `GET /api/qie-id/:qieId` | Resolve a profile |
| QIE ID | `POST /api/qie-id/:qieId/verify` | Operator verification |
| Keys | `POST /api/orgs/keys` | Issue an org-scoped key |
| Keys | `GET /api/orgs/keys`, `DELETE /api/orgs/keys/:keyId` | List or revoke keys |
| Deals | `POST /api/deals` | Create a deal sheet (`Idempotency-Key` supported) |
| Deals | `POST /api/deals/from-pain001` | Create from ISO 20022 `pain.001` XML |
| Deals | `GET /api/deals` | List deals the caller may see |
| Deals | `GET /api/deals/:id`, `POST /api/deals/:id/cancel` | Read or cancel a draft |
| Views | `GET /api/deals/:id/view` | Role-scoped view with redaction |
| Receipts | `GET /api/deals/:id/receipt?legIndex=0&format=xml` | Merkle receipt as JSON or XML |
| Relayer | `POST /api/deals/:id/relay-claim` | Gasless stealth claim |
| Relayer | `POST /api/deals/:id/joinsplit` | JoinSplit relay. Returns 409 for API-created deals |
| Webhooks | `POST/GET /api/webhooks`, `DELETE /api/webhooks/:id` | Signed event subscriptions |
| Compliance | `GET /api/compliance/deals/:id/audit-trail`, `/report` | Scoped audit events and report |
| QIEDEX | `GET /api/qiedex/quote` | Mainnet QIE to QUSDC quote. Returns 503 if the upstream fails |

The `POST /api/x402/deals` route is off and returns 503.

## Webhooks

Each delivery includes `X-QIE-Event`, `X-QIE-Timestamp`, and `X-QIE-Signature-256`. Verify them with `verifyWebhookSignature` from the SDK. Registration returns 503 until the server sets `WEBHOOK_ENCRYPTION_KEY`.

## Hosted API

The Charta project runs two hosted APIs with wallet-only login: testnet (chain 1983) and mainnet (chain 1990, real QUSDC). The SDK, MCP server and web app find it through a public `config.json`. It is a convenience for trying Charta. Run your own API if you need to control who can read stored deal fields.

## Operator settings

The operator is whoever runs the API server: the Charta project for the hosted API, or you when you self-host.

| Variable | Behavior |
|---|---|
| `TRUST_PROXY` | Proxy IPs or CIDR ranges allowed to set `X-Forwarded-For`. Empty trusts none. |
| `QIE_VERIFIER_ADDRESSES` | Wallets that may verify `.qie` IDs. Empty means nobody. |
| `QIE_CHAIN_ID` | Must match `QIE_RPC_URL`: 1983 or 1990. |
| `POLL_INTERVAL_MS` | Chain sync interval, 1000 to 2147483647. Default 10000. |
