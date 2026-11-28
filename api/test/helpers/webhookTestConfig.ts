import type { HostResolver } from "../../src/net/webhookTarget.js";

/** Fixed 32-byte AES key for tests only. Not a secret. */
export const TEST_WEBHOOK_ENCRYPTION_KEY = Buffer.from(
  "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  "hex"
);

/** Resolver that maps every hostname to a public documentation-free address. */
export const testPublicResolver: HostResolver = async () => [{ address: "93.184.216.34", family: 4 }];

/** Spread into buildApp config in tests that register webhooks. */
export function webhookTestConfig() {
  return {
    webhookEncryptionKey: TEST_WEBHOOK_ENCRYPTION_KEY,
    webhookResolver: testPublicResolver,
  };
}
