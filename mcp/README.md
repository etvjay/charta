# charta-mcp-server

An MCP server that lets AI agents create and read Charta deals on QIE. It runs over stdio and uses `charta-sdk`.

```sh
npx charta-mcp-server
```

Environment:

| Variable | Meaning |
| --- | --- |
| `CHARTA_SIGNER_PRIVATE_KEY` | Required. Private key the agent signs requests with. Keep it out of shared configs. |
| `CHARTA_API_URL` | Optional. Your own Charta API. Left out, the server finds the hosted API. |
| `CHARTA_NETWORK` | Optional. Set to `mainnet` to find the hosted mainnet API. Left out, the server uses testnet. |
| `CHARTA_API_KEY` | Optional. Not needed when the API allows wallet-only access. |

Tools: `charta_create_deal`, `charta_list_deals`, `charta_get_deal`, `charta_get_scoped_view`, `charta_get_receipt`, `charta_compliance_report`, `charta_ingest_pain001`, `charta_establish_business`, `charta_resolve_qie_id`, `charta_qiedex_quote`.

License: MIT.
