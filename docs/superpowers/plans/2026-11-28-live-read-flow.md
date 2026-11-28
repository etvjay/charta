# Plan 2: Live read flow

Goal: `/app` lets a user connect a wallet and an API key, load a deal by ID from a Charta API, and see the scoped view for their role.

Facts from the code (api/src/auth/dualFactorAuth.ts, sdk/src/client.ts):
- Every request carries x-api-key, x-wallet-address, x-wallet-signature, x-auth-timestamp, x-auth-nonce.
- Signed message: `QIE-DEAL-API:METHOD:pathWithQuery:timestamp:nonce:sha256(body)`, EIP-191 `signMessage`.
- `GET /api/deals/:id/view` returns the scoped view (roles ORIGINATOR, ACTOR, APPROVER, OBSERVER). The API needs `CORS_ALLOWED_ORIGINS` to include the UI origin.

Tasks
1. `ui/src/api/client.ts`: `ChartaClient` with a minimal signer (`getAddress`, `signMessage`), signed GET, typed `getView`. Test: a recovered signature matches the challenge the API would build; errors map to readable messages.
2. `ui/src/app/session.tsx`: in-memory session (API URL, key, signer). Nothing is written to storage. Test: no storage writes.
3. `ui/src/pages/AppPage.tsx`: connect panel (API URL, key, "Connect wallet"), deal ID form, scoped view renderer (legs table, redacted fields shown as absent, status, role badge, public tx link). Replaces AppSoon. Tests with a stub signer and stub fetch.
4. Docs: update PRODUCT/README UI row and the /docs quickstart with "open the app" steps plus CORS note; residual risk entry (key pasted into page memory).
5. Local demo: README steps to run the API with test keys and CORS, load a seeded deal.
Verification: vitest, build, headless browser run against a real local API with a funded-free seeded deal.
