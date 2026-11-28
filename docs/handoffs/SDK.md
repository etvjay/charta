# Handoff: `@qie/scoped-deal-sdk` TypeScript Business SDK

## Update: body-hash signing, dealSalt, PLONK helpers
- Request signing follows the body-hash rule. The signed message is `QIE-DEAL-API:METHOD:pathWithQuery:timestamp:nonce:bodySha256`, where `bodySha256` is the hex SHA-256 of the exact bytes sent. The client serializes the body once, hashes those bytes, and sends the same bytes.
- New exports: `computeDealId(creator, dealSalt)`, `randomDealSalt()`, and `encodePlonkProof(proof, publicSignals)`. The last returns the 768-byte `abi.encode(uint256[24])` proof and bytes32 public inputs.
- `createDeal` and `createDealFromPain001` accept an optional `dealSalt`. Responses are typed as `CreateDealResponse` (`dealId`, `dealIdBytes32`, `dealSalt`).
- Tests: `sdk/test/unit.test.ts` covers the deal id vector, salt generation, PLONK word order, signing over the exact body bytes, and `dealSalt` passthrough. `sdk/test/sdk.test.ts` derives the dealId with `computeDealId`.

## Summary of Changes
Created `/home/ubuntu/qie/sdk/` (`@qie/scoped-deal-sdk`) providing a typed Node/TypeScript client and cryptographic helpers for enterprise ERPs and counterparty integrations:

- `sdk/src/client.ts`: `QieDealClient` with automatic dual-factor auth header signing (`x-api-key`, `x-wallet-address`, `x-wallet-signature`, `x-auth-timestamp`, `x-auth-nonce` via any `ethers` `Signer`) and typed `QieApiError`:
  - Deals & ISO 20022: `createDeal`, `createDealFromPain001`, `listDeals`, `getScopedView`, `getReceipt`, `getReceiptCamt054Xml`
  - Relayer: `relayClaim`, `relayJoinSplit`
  - Org Keys & RBAC: `issueApiKey`, `listApiKeys`, `revokeApiKey`
  - Webhooks & Quotes: `registerWebhook`, `getQiedexQuote`, `getOpenApiSpec`
- `sdk/src/crypto.ts`:
  - `encryptEnvelope` / `decryptEnvelope` (ECDH secp256k1 + AES-256-GCM for client-side `encryptedTermsBlob` and note openings)
  - `deriveStealthPrivateKey` (ERC-5564-style stealth scalar derivation matching `api/src/crypto/stealth.ts`)
  - `verifyMerkleProof` (sorted-pair Keccak256 Merkle inclusion check)
  - `verifyWebhookSignature` (constant-time `timingSafeEqual` HMAC-SHA256 verification)
- `sdk/test/sdk.test.ts`: End-to-end integration tests against a live `Fastify` instance (`buildApp` on `127.0.0.1:0`) covering deal creation with `encryptedTermsBlob`, client decryption, Merkle proof verification, stealth private key derivation matching `stealthAddress`, `ChainSyncService` settlement + JSON/XML receipt retrieval, OpenAPI fetch, webhook HMAC verification, and `QieApiError`.
