# Handoff: Charta Developer Ecosystem (`charta-sdk`, QIE ID, REST, Compliance, x402, MCP)

## Summary of Changes
1. **QIE ID (`.qie`) Business Establishment & Resolution**:
   - `api/src/services/qieIdService.ts` + `qie_businesses` table (`api/src/db/sqlite.ts`).
   - `POST /api/orgs/establish` (binds `.qie` ID, legal name, jurisdiction, spendingPubKey to caller wallet; `409 Conflict` against hijacking).
   - `GET /api/qie-id/:qieId` + automatic `.qie` resolution & consistency checks in `QieIdService.resolveDealLegs()`.
2. **4-Layer Compliance Engine & Scoped Dossiers**:
   - `api/src/services/complianceService.ts`: Sanctions/denylist, amount cap, FATF Travel Rule (`>= 1,000 QUSDC`), QIE Pass KYC gate, append-only `audit_events`, and scoped `GET /api/compliance/deals/:id/audit-trail` + `GET /api/compliance/deals/:id/report` (redacting deal-wide totals and sensitive keys for non-originators).
3. **RESTful Completeness & Opt-In x402**:
   - `GET /api/deals/:id`, `POST /api/deals/:id/cancel`, `GET /api/webhooks`, `DELETE /api/webhooks/:webhookId`.
   - `api/src/middleware/x402.ts` (`POST /api/x402/deals`, `StaticX402Verifier`, `EvmX402Verifier` with EIP-191 payer signature verification, `x402_payments` replay table).
4. **`charta-sdk` (`sdk/`)**:
   - Renamed package from `@qie/scoped-deal-sdk` to `charta-sdk` (`ChartaClient` + `QieDealClient` alias, `createDealWithX402`, QIE ID, compliance, and webhook methods).
5. **MCP Server (`mcp/` — `@charta/mcp-server`) & Docs (`docs/`)**:
   - 10-tool JSON-RPC 2.0 MCP stdio server in `mcp/src/server.ts` & `mcp/src/index.ts`.
   - `docs/DEVELOPER-GUIDE.md` and `docs/COMPLIANCE-ARCHITECTURE.md`.
