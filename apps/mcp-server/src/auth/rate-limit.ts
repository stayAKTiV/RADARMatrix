export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function createRateLimiter(options: {
  windowMs?: number;
  maxRequests?: number;
  maxKeys?: number;
  now?: () => number;
} = {}): {
  consume(key: string): RateLimitResult;
  reset(): void;
} {
  const windowMs = options.windowMs && options.windowMs > 0 ? options.windowMs : 60_000;
  const maxRequests = options.maxRequests && options.maxRequests > 0 ? Math.floor(options.maxRequests) : 60;
  const maxKeys = options.maxKeys && options.maxKeys > 0 ? Math.floor(options.maxKeys) : 1000;
  const now = options.now || Date.now;
  const buckets = new Map<string, { windowStart: number; count: number }>();
  return {
    consume(key: string): RateLimitResult {
      const current = now();
      const windowStart = current - (current % windowMs);
      let bucket = buckets.get(key);
      if (!bucket || bucket.windowStart !== windowStart) {
        if (!bucket && buckets.size >= maxKeys) {
          const oldest = buckets.keys().next().value;
          if (oldest !== undefined) buckets.delete(oldest);
        }
        bucket = { windowStart, count: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      const allowed = bucket.count <= maxRequests;
      return {
        allowed,
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((windowStart + windowMs - current) / 1000)),
      };
    },
    reset(): void {
      buckets.clear();
    },
  };
}
