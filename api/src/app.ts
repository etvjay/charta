import Fastify, { type FastifyServerOptions } from "fastify";
import { createDbClient, type DbClient } from "./db/client.js";
import { runMigrations } from "./db/migrations.js";
import { ApiKeyService } from "./auth/apiKeyService.js";
import { newSessionConfig } from "./auth/dualFactorAuth.js";
import { RateLimiter } from "./middleware/rateLimiter.js";
import { DealService } from "./services/dealService.js";
import { ReceiptService } from "./services/receiptService.js";
import { WebhookService, type WebhookTransport } from "./services/webhookService.js";
import { ComplianceService, type CompliancePolicy } from "./services/complianceService.js";
import { QieIdService } from "./services/qieIdService.js";
import type { X402Config } from "./middleware/x402.js";
import { ChainSyncService, type IRelayerAdapter } from "./services/chainSyncService.js";
import { QiedexAdapter } from "./adapters/qiedexAdapter.js";
import type { IQiePassAdapter } from "./adapters/qiePassAdapter.js";
import { registerDealRoutes } from "./routes/deals.js";
import { registerChainNoteRoutes } from "./routes/chainNotes.js";
import { registerDocsRoutes } from "./routes/openapi.js";
import type { ApiKeyIdentity } from "./domain/types.js";
import type { HostResolver } from "./net/webhookTarget.js";
import { registerCors, registerRawBodyParsers, registerSecurityHeaders } from "./net/httpHardening.js";

/** Fields and headers that must never reach the logs. */
export const LOG_REDACT_PATHS = [
  "req.headers.authorization",
  'req.headers["x-api-key"]',
  'req.headers["x-wallet-signature"]',
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  "req.body.apiKey",
  "req.body.rawApiKey",
  "req.body.secret",
  "req.body.signature",
  "req.body.privateKey",
  "req.body.proof",
  'req.headers["x-payment"]',
  'req.headers["payment-signature"]',
];

/** Logger config with redaction. Pass a stream to capture output (tests). */
export function buildLoggerOptions(
  options: { level?: string; stream?: NodeJS.WritableStream } = {}
): FastifyServerOptions["logger"] {
  return {
    level: options.level ?? "info",
    redact: { paths: LOG_REDACT_PATHS, censor: "[Redacted]" },
    ...(options.stream ? { stream: options.stream } : {}),
  } as FastifyServerOptions["logger"];
}

export interface AppConfig {
  /** SQLite file path (or ':memory:'). Used when databaseUrl and db are not set. */
  dbPath?: string;
  /** postgres:// URL. When set, Postgres is used instead of SQLite. */
  databaseUrl?: string;
  /** Prebuilt client. The app uses it as-is and does not close it on shutdown. */
  db?: DbClient;
  apiKeys: Record<string, ApiKeyIdentity>;
  rateLimitMax?: number;
  relayerAdapter?: IRelayerAdapter;
  qiePassAdapter?: IQiePassAdapter;
  compliancePolicy?: CompliancePolicy;
  x402Config?: X402Config;
  /** Accept requests signed by a wallet with no API key, as a limited OPERATOR. Off by default. */
  walletOnlyAuth?: boolean;
  /** Lifetime of a wallet session token in ms. Defaults to one hour. */
  sessionTtlMs?: number;
  /** Secret that signs session tokens. Random per process when unset, so a restart ends all sessions. */
  sessionSecret?: string;
  /** Browser origins allowed for CORS (exact match). Unset or empty sends no cross-origin headers. */
  corsAllowedOrigins?: string[];
  /**
   * Proxy IP addresses or CIDR ranges (from parseTrustProxy) whose X-Forwarded-For value is used
   * for req.ip. Unset or empty trusts no proxy, so the socket address is always used.
   */
  trustProxy?: string[];
  /** Fastify logger options. Disabled by default; use buildLoggerOptions() for redacted logs. */
  logger?: FastifyServerOptions["logger"];
  /** 32-byte AES-256-GCM key for webhook secrets at rest. Without it, webhook registration returns 503. */
  webhookEncryptionKey?: Buffer;
  /** Hostname resolver used for webhook SSRF checks. Defaults to the system resolver. */
  webhookResolver?: HostResolver;
  /** Webhook delivery transport. Defaults to a pinned TLS POST. */
  webhookTransport?: WebhookTransport;
  /** Addresses allowed to verify QIE IDs (parseVerifierAddresses output). Unset or empty means nobody. */
  verifierAddresses?: string[];
  /** QIEDEX quote client. Defaults to the public QIEDEX API. Tests inject a fake fetch here. */
  qiedexAdapter?: QiedexAdapter;
}

/**
 * Maps AppConfig.trustProxy to the Fastify option. Fastify takes an array of IP addresses and CIDR
 * ranges as an allowlist of socket peers. X-Forwarded-For is read only when the socket peer is on
 * the list. An empty or missing list returns false, so no proxy is trusted.
 */
export function fastifyTrustProxy(trustProxy: string[] | undefined): false | string[] {
  return trustProxy && trustProxy.length > 0 ? [...trustProxy] : false;
}

export async function buildApp(config: AppConfig) {
  const app = Fastify({
    logger: config.logger ?? false,
    trustProxy: fastifyTrustProxy(config.trustProxy),
  });
  registerRawBodyParsers(app);
  registerSecurityHeaders(app);
  registerCors(app, config.corsAllowedOrigins ?? []);

  // Client errors (4xx) and 503 keep their status and message, which are written to be shown.
  // Every other error is logged here and sent as a generic 500, so no internal detail leaks.
  app.setErrorHandler((error, req, reply) => {
    const { statusCode, message } = (error ?? {}) as { statusCode?: unknown; message?: unknown };
    const safeMessage = typeof message === "string" ? message : "";
    if (typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 499) {
      return reply.code(statusCode).send({ error: safeMessage });
    }
    if (statusCode === 503) {
      return reply.code(503).send({ error: safeMessage });
    }
    req.log.error({ err: error }, "unhandled request error");
    return reply.code(500).send({ error: "Internal server error" });
  });

  const ownsDb = config.db === undefined;
  const db = config.db ?? (await createDbClient({ databaseUrl: config.databaseUrl, dbPath: config.dbPath }));
  if (ownsDb) {
    app.addHook("onClose", async () => {
      await db.close();
    });
  }
  await runMigrations(db);

  const apiKeyService = new ApiKeyService(db);
  await apiKeyService.bootstrapKeys(config.apiKeys);
  const rateLimiter = new RateLimiter(db, config.rateLimitMax ?? 120, 60_000);
  const dealService = new DealService(db);
  const receiptService = new ReceiptService(dealService);
  const webhookService = new WebhookService(db, {
    transport: config.webhookTransport,
    resolver: config.webhookResolver,
    encryptionKey: config.webhookEncryptionKey ?? null,
  });
  if (!webhookService.hasEncryptionKey()) {
    app.log.warn("WEBHOOK_ENCRYPTION_KEY is not set: webhook registration returns 503");
  }
  const legacySecrets = await webhookService.reencryptLegacySecrets();
  if (legacySecrets.reencrypted > 0) {
    app.log.info({ count: legacySecrets.reencrypted }, "re-encrypted legacy webhook secrets");
  }
  if (legacySecrets.unusable > 0) {
    app.log.warn({ count: legacySecrets.unusable }, "plaintext webhook secrets are refused until a key is configured");
  }
  const complianceService = new ComplianceService(db, config.compliancePolicy);
  const qieIdService = new QieIdService(db);
  const chainSyncService = new ChainSyncService(db, webhookService);
  const qiedexAdapter = config.qiedexAdapter ?? new QiedexAdapter();

  // Registration without the encryption key is refused by WebhookService.registerWebhook, which the
  // route calls only after authentication. An unauthenticated request therefore gets 401 either way.

  registerDealRoutes(app, {
    dealService,
    receiptService,
    qiedexAdapter,
    apiKeyService,
    webhookService,
    complianceService,
    qieIdService,
    rateLimiter,
    relayerAdapter: config.relayerAdapter,
    qiePassAdapter: config.qiePassAdapter,
    x402Config: config.x402Config,
    walletOnlyAuth: config.walletOnlyAuth,
    session: newSessionConfig(config.sessionTtlMs, config.sessionSecret),
    verifierAddresses: (config.verifierAddresses ?? []).map((address) => address.toLowerCase()),
    db,
  });
  registerChainNoteRoutes(app, { db });
  registerDocsRoutes(app);

  app.get("/health", async () => ({ status: "ok", service: "qie-scoped-deal-api" }));

  // Expose services for background sync / tests
  app.decorate("chainSyncService", chainSyncService);

  return app;
}
