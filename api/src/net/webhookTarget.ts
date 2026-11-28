import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicIpAddress } from "./publicIp.js";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolves a hostname to addresses. Injected in tests; production uses the system resolver. */
export type HostResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export class WebhookTargetError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "WebhookTargetError";
  }
}

export const defaultHostResolver: HostResolver = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

const BLOCKED_NAME_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];

export interface ParsedWebhookUrl {
  hostname: string;
  path: string;
}

/** Syntactic checks only: https scheme, no userinfo, port 443 (absent or explicit), a real host. */
export function parseWebhookUrl(rawUrl: string): ParsedWebhookUrl {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new WebhookTargetError("Invalid webhook URL");
  }
  if (url.protocol !== "https:") {
    throw new WebhookTargetError("Webhook URL must use https://");
  }
  if (url.username !== "" || url.password !== "" || /^https:\/\/[^/?#]*@/i.test(rawUrl.trim())) {
    throw new WebhookTargetError("Webhook URL must not contain credentials");
  }
  if (url.port !== "" && url.port !== "443") {
    throw new WebhookTargetError("Webhook URL port must be 443 or absent");
  }
  let hostname = url.hostname.toLowerCase();
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    hostname = hostname.slice(1, -1);
  }
  if (!hostname) {
    throw new WebhookTargetError("Webhook URL must include a host");
  }
  if (hostname === "localhost" || BLOCKED_NAME_SUFFIXES.some((s) => hostname.endsWith(s))) {
    throw new WebhookTargetError("Webhook URL targets a forbidden private or loopback host");
  }
  return { hostname, path: url.pathname + url.search };
}

export interface WebhookTarget {
  hostname: string;
  path: string;
  address: string;
  family: 4 | 6;
}

/** Upper bound on one DNS lookup. A lookup that has not answered by then fails the delivery. */
export const DNS_LOOKUP_TIMEOUT_MS = 3_000;

/** Rejects if the promise has not settled within ms. The timer is cleared as soon as the promise settles. */
async function withTimeout<T>(pending: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("DNS lookup timed out")), ms);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parses the URL, resolves the host (or uses an IP literal), and refuses unless every resolved
 * address is public. The first address is the one to connect to.
 */
export async function resolveWebhookTarget(rawUrl: string, resolver: HostResolver): Promise<WebhookTarget> {
  const { hostname, path } = parseWebhookUrl(rawUrl);
  let addresses: ResolvedAddress[];
  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    addresses = [{ address: hostname, family: literalVersion === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await withTimeout(resolver(hostname), DNS_LOOKUP_TIMEOUT_MS);
    } catch {
      throw new WebhookTargetError("Webhook host could not be resolved");
    }
  }
  if (addresses.length === 0) {
    throw new WebhookTargetError("Webhook host could not be resolved");
  }
  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      throw new WebhookTargetError("Webhook host resolves to a non-public address");
    }
  }
  const first = addresses[0];
  return { hostname, path, address: first.address, family: first.family };
}
