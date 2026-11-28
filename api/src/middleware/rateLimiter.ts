import { isIP } from "node:net";
import type { DbClient } from "../db/client.js";
import { ipv6Groups } from "../net/publicIp.js";

const IP_KEY_PREFIX = "ip:";

/**
 * Maps a rate-limit key to its bucket. An IPv6 client key (ip:<address>) becomes its /64 prefix, so
 * rotating addresses inside one /64 shares one bucket. An IPv4-mapped address (::ffff:a.b.c.d) is the
 * IPv4 address. Every other key is returned unchanged.
 */
export function rateLimitBucketKey(key: string): string {
  if (!key.startsWith(IP_KEY_PREFIX)) return key;
  const address = key.slice(IP_KEY_PREFIX.length).split("%")[0].toLowerCase();
  if (isIP(address) !== 6) return key;
  const groups = ipv6Groups(address);
  if (!groups) return key;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [a, b] = [groups[6] >> 8, groups[6] & 0xff];
    const [c, d] = [groups[7] >> 8, groups[7] & 0xff];
    return `${IP_KEY_PREFIX}${a}.${b}.${c}.${d}`;
  }
  return `${IP_KEY_PREFIX}${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec: number;
}

/**
 * Fixed-window rate limiter backed by the rate_limits table, so limits hold across processes
 * that share one database. Each consume is a single atomic upsert:
 * - A new or expired window starts at count 1 with window_start = now.
 * - Otherwise count is incremented. A request is allowed while count <= max(1, maxRequests),
 *   which matches the earlier in-memory semantics (the first max requests in a window pass).
 * - Denied requests get Retry-After = ceil(seconds until the window resets), at least 1.
 */
export class RateLimiter {
  private consumeCount = 0;

  constructor(
    private readonly db: DbClient,
    private readonly maxRequests: number = 120,
    private readonly windowMs: number = 60_000
  ) {}

  async consume(rawKey: string, nowMs: number = Date.now()): Promise<RateLimitDecision> {
    const key = rateLimitBucketKey(rawKey);
    this.consumeCount += 1;
    if (this.consumeCount % 500 === 0) {
      await this.db.run("DELETE FROM rate_limits WHERE window_start_ms <= ?", [nowMs - this.windowMs]);
    }

    const row = await this.db.get<{ window_start_ms: number; count: number }>(
      `INSERT INTO rate_limits (bucket_key, window_start_ms, count) VALUES (?, ?, 1)
       ON CONFLICT (bucket_key) DO UPDATE SET
         window_start_ms = CASE
           WHEN CAST(? AS BIGINT) >= rate_limits.window_start_ms + CAST(? AS BIGINT)
           THEN CAST(? AS BIGINT)
           ELSE rate_limits.window_start_ms END,
         count = CASE
           WHEN CAST(? AS BIGINT) >= rate_limits.window_start_ms + CAST(? AS BIGINT)
           THEN 1
           ELSE rate_limits.count + 1 END
       RETURNING window_start_ms, count`,
      [key, nowMs, nowMs, this.windowMs, nowMs, nowMs, this.windowMs, ]
    );
    if (!row) {
      throw new Error("rate limit upsert returned no row");
    }

    const windowStart = Number(row.window_start_ms);
    const count = Number(row.count);
    if (count <= Math.max(1, this.maxRequests)) {
      return { allowed: true, retryAfterSec: 0 };
    }
    const resetAtMs = windowStart + this.windowMs;
    const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }
}
