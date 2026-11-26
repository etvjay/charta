import Fastify from "fastify";
import cors from "@fastify/cors";
import { createDatabase } from "./db/sqlite.js";
import { ApiKeyService } from "./auth/apiKeyService.js";
import { RateLimiter } from "./middleware/rateLimiter.js";
import { DealService } from "./services/dealService.js";
import { ReceiptService } from "./services/receiptService.js";
import { WebhookService } from "./services/webhookService.js";
import { ComplianceService, type CompliancePolicy } from "./services/complianceService.js";
import { QieIdService } from "./services/qieIdService.js";
import type { X402Config } from "./middleware/x402.js";
import { ChainSyncService, type IRelayerAdapter } from "./services/chainSyncService.js";
import { QiedexAdapter } from "./adapters/qiedexAdapter.js";
import type { IQiePassAdapter } from "./adapters/qiePassAdapter.js";
import { registerDealRoutes } from "./routes/deals.js";
import { registerDocsRoutes } from "./routes/openapi.js";
import type { ApiKeyIdentity } from "./domain/types.js";

export interface AppConfig {
  dbPath: string;
  apiKeys: Record<string, ApiKeyIdentity>;
  rateLimitMax?: number;
  relayerAdapter?: IRelayerAdapter;
  qiePassAdapter?: IQiePassAdapter;
  compliancePolicy?: CompliancePolicy;
  x402Config?: X402Config;
  webhookFetch?: typeof fetch;
}

export async function buildApp(config: AppConfig) {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const db = createDatabase(config.dbPath);
  const apiKeyService = new ApiKeyService(db, config.apiKeys);
  const rateLimiter = new RateLimiter(config.rateLimitMax ?? 120, 60_000);
  const dealService = new DealService(db);
  const receiptService = new ReceiptService(dealService);
  const webhookService = new WebhookService(db, config.webhookFetch);
  const complianceService = new ComplianceService(db, config.compliancePolicy);
  const qieIdService = new QieIdService(db);
  const chainSyncService = new ChainSyncService(db, webhookService);
  const qiedexAdapter = new QiedexAdapter();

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
    db,
  });
  registerDocsRoutes(app);

  app.get("/health", async () => ({ status: "ok", service: "qie-scoped-deal-api" }));

  // Expose services for background sync / tests
  app.decorate("chainSyncService", chainSyncService);

  return app;
}
