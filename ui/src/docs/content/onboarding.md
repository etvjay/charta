# Onboard a business and get an API key

A business can start with only a wallet. An API key is for systems and agents that run without a person. The steps below work on the hosted APIs (testnet and mainnet) and on any API you run.

## Steps

1. **Register a .qie name.** Open the app at `/app/business`, or call `establishBusiness` in the SDK. You give a name such as `acme.qie`, a legal name, and a two-letter country code. Your wallet signs the request. The name belongs to the first wallet that registers it.
2. **Wait for verification.** A verifier reviews the business and verifies the name. The verifier is a wallet that the API operator lists in `QIE_VERIFIER_ADDRESSES`. A verifier cannot verify its own name. Changing the legal name, country, or key clears verification.
3. **Create a key.** After verification, the same wallet can create an API key. The key is shown once.
4. **Use the key.** Pass it as `apiKey` to the SDK, or set `CHARTA_API_KEY` for the MCP server. Every request still needs a signature from your wallet, so a stolen key alone does nothing.

## Check that it worked

- `resolveQieId("acme.qie")` returns `operatorVerifiedAt`. It is a timestamp once the business is verified and `null` before.
- `listApiKeys()` lists your keys. `revokeApiKey(keyId)` ends one.
- A request with the key succeeds. A request with a wrong key returns 401.

## Why verification comes first

A verified name is what lets other parties pay a business by name. If anyone could get a key and a verified name by asking, a stranger could pose as your supplier. So registration is open, and keys and payouts by name wait for a verifier.

## Run your own verifier

Set `QIE_VERIFIER_ADDRESSES` on your API to one or more wallet addresses. Keep each verifier key separate from any business key. For production, use a wallet that several people control.
