import { buildApp, buildLoggerOptions } from "./app.js";
import { parseEncryptionKey } from "./crypto/secretBox.js";
import { EvmRelayerAdapter, pollVaultEvents } from "./adapters/evmRelayerAdapter.js";
import { EvmQiePassAdapter } from "./adapters/qiePassAdapter.js";
import { createDbClient } from "./db/client.js";
import { runMigrations } from "./db/migrations.js";
import { ChainSyncBusyError, type ChainSyncService } from "./services/chainSyncService.js";
import { RelayerGuard, relayerGuardConfigFromEnv } from "./services/relayerGuard.js";
import { parseApiKeysJson, parseChainId, parsePollIntervalMs, parseTrustProxy, parseVerifierAddresses } from "./config/env.js";
import { sanitizeErrorForLog } from "./net/logSanitize.js";

const PORT = Number(process.env.PORT ?? 4000);
const DATABASE_URL = process.env.DATABASE_URL?.trim() || undefined;
const DB_PATH = process.env.DB_PATH ?? "./qie-deals.sqlite";

// Bootstrap keys are validated before any I/O. A malformed entry stops startup and the error names its index.
const apiKeys = parseApiKeysJson(process.env.API_KEYS_JSON);

const rpcUrl = process.env.QIE_RPC_URL;
const vaultAddress = process.env.QIE_VAULT_ADDRESS;
const relayerPrivateKey = process.env.RELAYER_PRIVATE_KEY;
const qiePassRegistry = process.env.QIE_PASS_REGISTRY_ADDRESS;
// Chain sync only runs when the RPC and vault are configured. Then the chain id must be a known QIE network.
const expectedChainId = rpcUrl && vaultAddress ? parseChainId(process.env.QIE_CHAIN_ID) : undefined;

// Operator verifiers for QIE IDs. Parsed before any I/O, so a malformed value stops startup.
const VERIFIER_ADDRESSES = parseVerifierAddresses(process.env.QIE_VERIFIER_ADDRESSES);

// Chain sync poll interval. Parsed before any I/O: setInterval with NaN or a tiny value would spin.
const POLL_INTERVAL_MS = parsePollIntervalMs(process.env.POLL_INTERVAL_MS);

// One database handle is shared by the app, the relayer gas guard, and chain sync.
const db = await createDbClient({ databaseUrl: DATABASE_URL, dbPath: DB_PATH });
await runMigrations(db);

const relayerAdapter =
  rpcUrl && vaultAddress && relayerPrivateKey
    ? new EvmRelayerAdapter(rpcUrl, vaultAddress, relayerPrivateKey, {
        guard: new RelayerGuard(db, relayerGuardConfigFromEnv()),
      })
    : undefined;

const qiePassAdapter =
  rpcUrl && qiePassRegistry ? new EvmQiePassAdapter(rpcUrl, qiePassRegistry) : undefined;

const CORS_ALLOWED_ORIGINS = (process.env.CORS_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);
// X-Forwarded-For is trusted only when the socket peer is a proxy listed in TRUST_PROXY.
// TRUST_PROXY is a comma-separated list of proxy IP addresses or CIDR ranges. Empty trusts no proxy.
const TRUST_PROXY = parseTrustProxy(process.env.TRUST_PROXY);

const webhookKeyRaw = process.env.WEBHOOK_ENCRYPTION_KEY?.trim();
const webhookEncryptionKey = webhookKeyRaw ? parseEncryptionKey(webhookKeyRaw) : undefined;
if (!webhookEncryptionKey) {
  console.warn("WEBHOOK_ENCRYPTION_KEY is not set: webhook registration will return 503.");
}

const app = await buildApp({
  db,
  apiKeys,
  relayerAdapter,
  qiePassAdapter,
  corsAllowedOrigins: CORS_ALLOWED_ORIGINS,
  trustProxy: TRUST_PROXY,
  logger: buildLoggerOptions({ level: process.env.LOG_LEVEL ?? "info" }),
  webhookEncryptionKey,
  verifierAddresses: VERIFIER_ADDRESSES,
  walletOnlyAuth: process.env.ALLOW_WALLET_ONLY_AUTH === "true",
  sessionSecret: process.env.SESSION_SECRET?.trim() || undefined,
});
app.addHook("onClose", async () => {
  await db.close();
});

if (rpcUrl && vaultAddress) {
  const chainSyncService = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
  const intervalMs = POLL_INTERVAL_MS;
  const confirmations = Number(process.env.CHAIN_CONFIRMATIONS ?? 12);
  const maxReorgDepth = Number(process.env.CHAIN_MAX_REORG_DEPTH ?? 64);
  if (!Number.isInteger(confirmations) || confirmations < 0) throw new Error("CHAIN_CONFIRMATIONS must be an integer >= 0");
  if (!Number.isInteger(maxReorgDepth) || maxReorgDepth < 1) throw new Error("CHAIN_MAX_REORG_DEPTH must be an integer >= 1");
  setInterval(() => {
    void pollVaultEvents(rpcUrl, vaultAddress, chainSyncService, { confirmations, maxReorgDepth, expectedChainId }).catch((err) => {
      // An overlapping pass is expected when a poll runs long. It is not an error.
      if (err instanceof ChainSyncBusyError) return;
      console.error("Chain sync poll failed:", sanitizeErrorForLog(err));
    });
  }, intervalMs);
}

await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(
  `QIE Scoped Deal API listening on :${PORT} (storage: ${DATABASE_URL ? "postgres" : `sqlite ${DB_PATH}`})`
);
