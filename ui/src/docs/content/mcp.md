# MCP server

`@charta/mcp-server` exposes Charta to AI agents over the Model Context Protocol. It is not published to npm yet. Build it from `mcp/` with `npm install && npm run build`.

## Configure your client

```json
{
  "mcpServers": {
    "charta": {
      "command": "node",
      "args": ["/path/to/charta/mcp/dist/index.js"],
      "env": {
        "CHARTA_API_URL": "http://127.0.0.1:4000",
        "CHARTA_API_KEY": "your-api-key",
        "CHARTA_SIGNER_PRIVATE_KEY": "your-signer-key"
      }
    }
  }
}
```

Use a dedicated signer key with no other funds. An agent that holds the key can sign API requests as that wallet.

## Tools

- `charta_establish_business`
- `charta_resolve_qie_id`
- `charta_create_deal`
- `charta_list_deals`
- `charta_get_deal`
- `charta_get_scoped_view`
- `charta_get_receipt`
- `charta_ingest_pain001`
- `charta_compliance_report`
- `charta_qiedex_quote`

`charta_create_deal` and `charta_ingest_pain001` accept an optional `dealSalt` and return `dealIdBytes32` and `dealSalt`.

## x402

Pay-per-deal access for agents is off. The `POST /api/x402/deals` route returns 503.
