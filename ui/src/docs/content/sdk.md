# SDK

`charta-sdk` is a TypeScript client for the API, plus helpers for stealth keys, receipts, and proofs. It is not published to npm yet. Build it from the `sdk/` directory with `npm install && npm run build`.

## Create a client

```ts
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";

const charta = new ChartaClient({
  baseUrl: "http://127.0.0.1:4000",
  apiKey: process.env.CHARTA_API_KEY!,
  signer: new Wallet(process.env.CHARTA_PRIVATE_KEY!),
});
```

## Client methods

- Deals: `createDeal`, `listDeals`, `getDeal`, `cancelDeal`.
- Views and receipts: `getScopedView`, `getReceipt`.
- Relayer: `relayClaim`, `relayJoinSplit`.
- Identity and keys: `establishBusiness`, `resolveQieId`, `verifyQieId`, `issueApiKey`, `listApiKeys`, `revokeApiKey`.
- Compliance and webhooks: `getAuditTrail`, `getComplianceReport`, `registerWebhook`, `listWebhooks`, `revokeWebhook`.
- Other: `getQiedexQuote`, `getOpenApiSpec`.

## Helpers

- `computeDealId` and `randomDealSalt` match the vault's deal id rule.
- `claimApprovalDigest` and `joinSplitApprovalDigest` build the digest an approver signs.
- `encryptEnvelope`, `decryptEnvelope`, and `deriveStealthPrivateKey` handle stealth envelopes.
- `verifyMerkleProof` and `verifyWebhookSignature` check receipts and webhooks.
- `encodePlonkProof` encodes a snarkjs PLONK proof for the vault.

Keep private keys in the environment or a keystore. Never put them in source code.
