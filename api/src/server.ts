import { buildApp } from "./app.js";
import { EvmRelayerAdapter, pollVaultEvents } from "./adapters/evmRelayerAdapter.js";
import { EvmQiePassAdapter } from "./adapters/qiePassAdapter.js";
import type { ChainSyncService } from "./services/chainSyncService.js";

const PORT = Number(process.env.PORT ?? 4000);
const DB_PATH = process.env.DB_PATH ?? "./qie-deals.sqlite";

const apiKeys = process.env.API_KEYS_JSON
  ? (JSON.parse(process.env.API_KEYS_JSON) as Record<string, { actorAddress: string; qieId: string }>)
  : {};

const rpcUrl = process.env.QIE_RPC_URL;
const vaultAddress = process.env.QIE_VAULT_ADDRESS;
const relayerPrivateKey = process.env.RELAYER_PRIVATE_KEY;
const qiePassRegistry = process.env.QIE_PASS_REGISTRY_ADDRESS;

const relayerAdapter =
  rpcUrl && vaultAddress && relayerPrivateKey
    ? new EvmRelayerAdapter(rpcUrl, vaultAddress, relayerPrivateKey)
    : undefined;

const qiePassAdapter =
  rpcUrl && qiePassRegistry ? new EvmQiePassAdapter(rpcUrl, qiePassRegistry) : undefined;

const app = await buildApp({
  dbPath: DB_PATH,
  apiKeys,
  relayerAdapter,
  qiePassAdapter,
});

if (rpcUrl && vaultAddress) {
  const chainSyncService = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
  const intervalMs = Number(process.env.POLL_INTERVAL_MS ?? 10_000);
  setInterval(() => {
    void pollVaultEvents(rpcUrl, vaultAddress, chainSyncService).catch((err) => {
      console.error("Chain sync poll failed:", err);
    });
  }, intervalMs);
}

await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(`QIE Scoped Deal API listening on :${PORT}`);
