# charta-api

The Charta scoped deal API for QIE: wallet-signed deal sheets, role-scoped views, receipts, and a gas-guarded claim relayer. It needs Node 22 or later.

```sh
npx charta-api
```

Main environment variables:

| Variable | Meaning |
| --- | --- |
| `PORT` | Listen port (default 4000) |
| `DATABASE_URL` | Postgres URL. Without it the API uses SQLite at `DB_PATH`. |
| `QIE_RPC_URL`, `QIE_VAULT_ADDRESS`, `QIE_CHAIN_ID` | Chain connection for sync and relaying |
| `RELAYER_PRIVATE_KEY` | Key that pays gas for relayed claims. Use a small, dedicated balance. |
| `API_KEYS_JSON` | Bootstrap API keys |
| `ALLOW_WALLET_ONLY_AUTH` | `true` lets a wallet signature alone act as a limited operator |
| `CORS_ALLOWED_ORIGINS` | Browser origins allowed to call the API |

Scoped views are access control in this API, not cryptography. The operator stores deal fields in plaintext. Claim payouts are public on chain.

License: MIT.
