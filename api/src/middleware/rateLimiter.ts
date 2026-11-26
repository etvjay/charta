export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  constructor(
    private readonly maxRequests: number = 120,
    private readonly windowMs: number = 60_000
  ) {}

  consume(key: string, nowMs: number = Date.now()): { allowed: boolean; retryAfterSec: number } {
    if (this.buckets.size > 1000) {
      for (const [k, v] of this.buckets) {
        if (nowMs >= v.resetAtMs) this.buckets.delete(k);
      }
    }
    const entry = this.buckets.get(key);
    if (!entry || nowMs >= entry.resetAtMs) {
      this.buckets.set(key, { count: 1, resetAtMs: nowMs + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }

    if (entry.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAtMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    entry.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}
