# charta-sdk

TypeScript SDK for the Charta scoped deal API on QIE. Create a multi-party deal, read the view meant for your role, approve and claim payments, and verify receipts.

```sh
npm install charta-sdk ethers
```

```ts
import { ChartaClient } from "charta-sdk";
import { Wallet } from "ethers";

const client = new ChartaClient({
  baseUrl: "https://your-charta-api.example",
  apiKey: "", // empty when the API runs with wallet-only access
  signer: new Wallet(process.env.PRIVATE_KEY!),
});

const { deals } = await client.listDeals();
const view = await client.getScopedView(String(deals[0].dealId));
```

Every request is signed by the wallet. Scoped views are access control in the API, not cryptography: the API operator can read the deal fields it stores. Claim payouts are public on chain.

License: MIT.
