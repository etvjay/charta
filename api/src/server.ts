import { buildApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 4000);
const DB_PATH = process.env.DB_PATH ?? "./qie-deals.sqlite";

const apiKeys = process.env.API_KEYS_JSON
  ? (JSON.parse(process.env.API_KEYS_JSON) as Record<string, { actorAddress: string; qieId: string }>)
  : {};

const app = await buildApp({ dbPath: DB_PATH, apiKeys });
await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(`QIE Scoped Deal API listening on :${PORT}`);
