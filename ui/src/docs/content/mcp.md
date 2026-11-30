# MCP server

`charta-mcp-server` exposes Charta to AI agents over the Model Context Protocol. It is on npm and runs over stdio.

## Configure your client

```json
{
  "mcpServers": {
    "charta": {
      "command": "npx",
      "args": ["-y", "charta-mcp-server"],
      "env": {
        "CHARTA_SIGNER_PRIVATE_KEY": "your-signer-key"
      }
    }
  }
}
```

Only the signer key is required. The server finds the hosted testnet API by itself. Set `CHARTA_NETWORK=mainnet` to use the hosted mainnet API, which moves real QUSDC. To use your own API, add `CHARTA_API_URL`, and `CHARTA_API_KEY` if it issued one.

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

Hosted deals are claimed on their leg page in the web app, and deals made on the Transfers page are claimed on the Transfers page.

## x402

Pay-per-deal access for agents is off. The `POST /api/x402/deals` route returns 503.
