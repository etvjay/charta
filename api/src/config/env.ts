import { isIP } from "node:net";

/** Largest delay setInterval accepts. A larger value overflows and fires about every millisecond. */
export const POLL_INTERVAL_MAX_MS = 2_147_483_647;
export const POLL_INTERVAL_DEFAULT_MS = 10_000;
export const POLL_INTERVAL_MIN_MS = 1_000;

/**
 * Parses TRUST_PROXY: a comma-separated list of proxy IP addresses or CIDR ranges (IPv4 or IPv6).
 * Only a connection whose socket peer is on this list has its X-Forwarded-For value used. Empty or
 * unset means no proxy is trusted. A bare integer, "true", or any malformed entry throws, and the
 * error names TRUST_PROXY without echoing the value.
 */
export function parseTrustProxy(raw: string | undefined): string[] {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return [];
  const entries = value.split(",").map((entry) => entry.trim());
  if (!entries.every(isTrustProxyEntry)) {
    throw new Error("TRUST_PROXY must be empty or a comma-separated list of IP addresses or CIDR ranges");
  }
  return entries;
}

function isTrustProxyEntry(entry: string): boolean {
  const slash = entry.indexOf("/");
  const address = slash === -1 ? entry : entry.slice(0, slash);
  const version = isIP(address);
  if (version === 0) return false;
  if (slash === -1) return true;
  const prefix = entry.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

/**
 * Parses POLL_INTERVAL_MS. Unset or empty uses the 10000 ms default. Otherwise the value must be an
 * integer from 1000 to 2147483647, and the error names POLL_INTERVAL_MS.
 */
export function parsePollIntervalMs(raw: string | undefined): number {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return POLL_INTERVAL_DEFAULT_MS;
  const ms = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(ms) || ms < POLL_INTERVAL_MIN_MS || ms > POLL_INTERVAL_MAX_MS) {
    throw new Error(`POLL_INTERVAL_MS must be an integer from ${POLL_INTERVAL_MIN_MS} to ${POLL_INTERVAL_MAX_MS}`);
  }
  return ms;
}

export interface BootstrapApiKeyEntry {
  actorAddress: string;
  qieId: string;
}

/**
 * Parses API_KEYS_JSON: a JSON object keyed by API key. Unset or empty means no bootstrap keys.
 * Each entry needs a non-empty key, an actorAddress of 0x plus 40 hex characters, and a non-empty qieId
 * string (the api_keys row stores it as NOT NULL). Errors name API_KEYS_JSON and the zero-based entry
 * index, never the value.
 */
export function parseApiKeysJson(raw: string | undefined): Record<string, BootstrapApiKeyEntry> {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("API_KEYS_JSON must be valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("API_KEYS_JSON must be a JSON object keyed by API key");
  }
  const entries = Object.entries(parsed).map(([key, entry], index): [string, BootstrapApiKeyEntry] => {
    if (key.trim() === "") {
      throw new Error(`API_KEYS_JSON entry ${index} must have a non-empty key`);
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`API_KEYS_JSON entry ${index} must be an object with actorAddress`);
    }
    const { actorAddress, qieId } = entry as { actorAddress?: unknown; qieId?: unknown };
    if (typeof actorAddress !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(actorAddress)) {
      throw new Error(`API_KEYS_JSON entry ${index} actorAddress must be 0x followed by 40 hex characters`);
    }
    if (typeof qieId !== "string" || qieId.trim() === "") {
      throw new Error(`API_KEYS_JSON entry ${index} qieId must be a non-empty string`);
    }
    return [key, { actorAddress, qieId }];
  });
  return Object.fromEntries(entries);
}

/** Parses QIE_CHAIN_ID. Only the QIE Testnet (1983) and Mainnet (1990) ids are accepted. */
export function parseChainId(raw: string | undefined): 1983 | 1990 {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "1983") return 1983;
  if (value === "1990") return 1990;
  throw new Error("QIE_CHAIN_ID must be 1983 (QIE Testnet) or 1990 (QIE Mainnet)");
}

/**
 * Parses QIE_VERIFIER_ADDRESSES: comma-separated 0x addresses (40 hex digits each). Unset or empty means no
 * verifier. Entries are trimmed, lowercased, and deduplicated in order. A malformed entry throws, and the
 * error names the variable.
 */
export function parseVerifierAddresses(raw: string | undefined): string[] {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return [];
  const addresses: string[] = [];
  for (const entry of value.split(",")) {
    const address = entry.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
      throw new Error("QIE_VERIFIER_ADDRESSES must be comma-separated 0x addresses with 40 hex digits each");
    }
    const lower = address.toLowerCase();
    if (!addresses.includes(lower)) addresses.push(lower);
  }
  return addresses;
}
