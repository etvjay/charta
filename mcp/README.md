# charta-mcp-server

An MCP server that lets AI agents create and read Charta deals on QIE. It runs over stdio and uses `charta-sdk`.

```sh
npx charta-mcp-server
```

Environment:

| Variable | Meaning |
| --- | --- |
| `CHARTA_API_URL` | Charta API base URL (default `http://127.0.0.1:4000`) |
| `CHARTA_API_KEY` | API key, empty when the API allows wallet-only access |
| `CHARTA_SIGNER_PRIVATE_KEY` | Private key the agent signs requests with. Keep it out of shared configs. |

Tools: `charta_create_deal`, `charta_list_deals`, `charta_get_deal`, `charta_get_scoped_view`, `charta_get_receipt`, `charta_compliance_report`, `charta_ingest_pain001`, `charta_establish_business`, `charta_resolve_qie_id`, `charta_qiedex_quote`.

License: MIT.
