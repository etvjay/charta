import { FetchRequest, JsonRpcProvider } from "ethers";

export type ReadNetwork = "testnet" | "mainnet";

const CHAIN_IDS: Record<ReadNetwork, number> = { testnet: 1983, mainnet: 1990 };

/**
 * Public read endpoints in the order they are tried. Each allows the app's origin in CORS preflight and
 * reports its network's chain id (checked 2026-11-30, see docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md).
 * Testnet rpc6 did not answer, so it is left out.
 */
export const READ_RPC_URLS: Record<ReadNetwork, string[]> = {
  testnet: [1, 2, 3, 4, 5].map((n) => `https://rpc${n}testnet.qie.digital`),
  mainnet: [1, 2, 3, 4, 5].map((n) => `https://rpc${n}mainnet.qie.digital`),
};

export interface ReadRetryOptions {
  /** Full passes over the endpoint list. Default 3. */
  rounds?: number;
  /** The wait before the second round. Each later round waits twice as long. Default 500 ms. */
  baseDelayMs?: number;
  /** Builds the provider for one endpoint. Tests inject fakes here. */
  makeProvider?: (url: string, chainId: number) => JsonRpcProvider;
}

/**
 * A read request with a 15 second timeout. ethers waits 5 minutes by default, which would stall a read
 * on an endpoint that accepts the connection and never answers.
 */
export function readRequest(url: string): FetchRequest {
  const request = new FetchRequest(url);
  request.timeout = 15_000;
  return request;
}

const providers = new Map<string, JsonRpcProvider>();

/** One provider per endpoint. staticNetwork skips the chain id lookup that ethers makes before each request. */
function defaultProvider(url: string, chainId: number): JsonRpcProvider {
  let provider = providers.get(url);
  if (!provider) {
    provider = new JsonRpcProvider(readRequest(url), chainId, { staticNetwork: true });
    providers.set(url, provider);
  }
  return provider;
}

/**
 * Runs a read against the network's endpoints in order. An error moves on to the next endpoint. After a full
 * round fails, it waits and tries the whole list again. When the rounds run out, it throws the last error.
 */
export async function withReadRetry<T>(
  network: ReadNetwork,
  run: (provider: JsonRpcProvider) => Promise<T>,
  opts: ReadRetryOptions = {},
): Promise<T> {
  const { rounds = 3, baseDelayMs = 500, makeProvider = defaultProvider } = opts;
  let lastError: unknown = new Error(`No read endpoint is configured for ${network}.`);
  for (let round = 0; round < rounds; round++) {
    if (round > 0) await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (round - 1)));
    for (const url of READ_RPC_URLS[network]) {
      try {
        return await run(makeProvider(url, CHAIN_IDS[network]));
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw lastError;
}

/**
 * Runs a read against every endpoint at once and keeps the first answer.
 *
 * The endpoints answer at very different speeds. On QIE Mainnet a wide `eth_getLogs` over history takes about
 * 23 seconds on rpc1 and under one second on rpc5 (measured 2026-11-30). Trying them one after another makes a
 * scan wait for the slow endpoint to fail first, so a scan that reads many blocks takes minutes. Asking them all
 * at once means the fastest endpoint answers and the rest are ignored.
 *
 * A read that fails on every endpoint is retried as a whole round, the same as `withReadRetry`.
 */
export async function withReadRace<T>(
  network: ReadNetwork,
  run: (provider: JsonRpcProvider) => Promise<T>,
  opts: ReadRetryOptions = {},
): Promise<T> {
  const { rounds = 3, baseDelayMs = 500, makeProvider = defaultProvider } = opts;
  let lastError: unknown = new Error(`No read endpoint is configured for ${network}.`);
  for (let round = 0; round < rounds; round++) {
    if (round > 0) await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (round - 1)));
    try {
      // Promise.any settles on the first success. It only rejects when every endpoint failed.
      return await Promise.any(READ_RPC_URLS[network].map((url) => run(makeProvider(url, CHAIN_IDS[network]))));
    } catch (error) {
      // The last endpoint's error is the one the caller gets, as in withReadRetry.
      const reasons = error instanceof AggregateError ? error.errors : [error];
      lastError = reasons[reasons.length - 1] ?? lastError;
    }
  }
  throw lastError;
}
