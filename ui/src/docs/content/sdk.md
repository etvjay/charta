# SDK

`charta-sdk` is a TypeScript client for the API, plus helpers for stealth keys, receipts, and proofs. It is on npm.

```bash
npm install charta-sdk ethers
```

## Create a client

```ts
import { Wallet } from "ethers";
import { ChartaClient } from "charta-sdk";

// No URL and no API key: the client finds the hosted Charta API and signs with your wallet.
const charta = new ChartaClient({ signer: new Wallet(process.env.CHARTA_PRIVATE_KEY!) });
```

To use your own API, pass `baseUrl`. Add `apiKey` if your API issued one. You can also pass `configUrl` to point discovery at your own `config.json`.

By default the client uses the hosted QIE Testnet API (chain 1983). Pass `network: "mainnet"` to use the hosted mainnet API (chain 1990), which moves real QUSDC. Both are run by the Charta project. Its operator can read the deal fields it stores. See "What is public".

## Client methods

- Deals: `createDeal`, `listDeals`, `getDeal`, `cancelDeal`.
- Views and receipts: `getScopedView`, `getReceipt`.
- Relayer: `relayClaim`, `relayJoinSplit`.
- Identity and keys: `establishBusiness`, `resolveQieId`, `verifyQieId`, `issueApiKey`, `listApiKeys`, `revokeApiKey`. A wallet-only user cannot call the key and verify methods.
- Compliance and webhooks: `getAuditTrail`, `getComplianceReport`, `registerWebhook`, `listWebhooks`, `revokeWebhook`.
- Other: `getQiedexQuote`, `getOpenApiSpec`.

Hosted deals are claimed on their leg page in the web app, and deals made on the Transfers page are claimed on the Transfers page.

## Helpers

- `computeDealId` and `randomDealSalt` match the vault's deal id rule.
- `claimApprovalDigest` and `joinSplitApprovalDigest` build the digest an approver signs.
- `encryptEnvelope`, `decryptEnvelope`, and `deriveStealthPrivateKey` handle stealth envelopes.
- `verifyMerkleProof` and `verifyWebhookSignature` check receipts and webhooks.
- `encodePlonkProof` encodes a snarkjs PLONK proof for the vault.

Keep private keys in the environment or a keystore. Never put them in source code.
