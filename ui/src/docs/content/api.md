# API reference

The API serves its own spec at `/openapi.json` and a browsable page at `/docs`.

## Authentication

Every authenticated request sends five headers: `x-api-key`, `x-wallet-address`, `x-wallet-signature`, `x-auth-timestamp`, and `x-auth-nonce`. The SDK sets them.

## Request signing

If you sign requests yourself:

1. Hash the exact body bytes you will send. `bodySha256` is the lowercase hex SHA-256 of those bytes. With no body, use the SHA-256 of the empty string.
2. Build the message `QIE-DEAL-API:${METHOD}:${pathWithQuery}:${timestamp}:${nonce}:${bodySha256}`. `METHOD` is uppercase.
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

## Operator settings

| Variable | Behavior |
|---|---|
| `TRUST_PROXY` | Proxy IPs or CIDR ranges allowed to set `X-Forwarded-For`. Empty trusts none. |
| `QIE_VERIFIER_ADDRESSES` | Wallets that may verify `.qie` IDs. Empty means nobody. |
| `QIE_CHAIN_ID` | Must match `QIE_RPC_URL`: 1983 or 1990. |
| `POLL_INTERVAL_MS` | Chain sync interval, 1000 to 2147483647. Default 10000. |
