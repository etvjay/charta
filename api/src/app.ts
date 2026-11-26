import Fastify from "fastify";
import cors from "@fastify/cors";
import { createDatabase } from "./db/sqlite.js";
import { DealService } from "./services/dealService.js";
import { registerDealRoutes } from "./routes/deals.js";
import type { ApiKeyIdentity } from "./domain/types.js";

export interface AppConfig {
  dbPath: string;
  apiKeys: Record<string, ApiKeyIdentity>;
}

export async function buildApp(config: AppConfig) {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const db = createDatabase(config.dbPath);
  const dealService = new DealService(db);

  registerDealRoutes(app, dealService, config.apiKeys, db);

  app.get("/health", async () => ({ status: "ok", service: "qie-scoped-deal-api" }));

  return app;
}
