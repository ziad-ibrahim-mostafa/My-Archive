import { getWriteDb } from '@/lib/db';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Checks whether `key` is currently rate-limited without incrementing the counter.
 */
export function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  const { sqlite } = getWriteDb();
  const row = sqlite
    .prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?')
    .get(key) as { count: number; reset_at: number } | undefined;

  if (!row || row.reset_at <= now) {
    return {
      allowed: true,
      remaining: maxAttempts,
      retryAfterSeconds: 0,
    };
  }

  if (row.count >= maxAttempts) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((row.reset_at - now) / 1000)
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  return {
    allowed: true,
    remaining: maxAttempts - row.count,
    retryAfterSeconds: 0,
  };
}

/**
 * Increments the rate-limit counter for `key` (persisted in SQLite so restarts do not reset lockouts).
 * If the limit is exceeded, applies exponential backoff up to 24 hours.
 */
export function consumeRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  const { sqlite } = getWriteDb();

  const tx = sqlite.transaction(() => {
    const row = sqlite
      .prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?')
      .get(key) as { count: number; reset_at: number } | undefined;

    if (!row || row.reset_at <= now) {
      const resetAt = now + windowMs;
      sqlite
        .prepare(
          'INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)'
        )
        .run(key, resetAt);
      return {
        allowed: true,
        remaining: Math.max(0, maxAttempts - 1),
        retryAfterSeconds: 0,
      };
    }

    const nextCount = row.count + 1;
    // Exponential lockout when repeatedly exceeding maxAttempts
    const overflow = Math.max(0, nextCount - maxAttempts);
    const multiplier = overflow > 0 ? Math.min(16, Math.pow(2, overflow - 1)) : 1;
    const nextResetAt =
      overflow > 0
        ? Math.max(row.reset_at, now + windowMs * multiplier)
        : row.reset_at;

    sqlite
      .prepare('UPDATE rate_limits SET count = ?, reset_at = ? WHERE key = ?')
      .run(nextCount, nextResetAt, key);

    if (nextCount > maxAttempts) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((nextResetAt - now) / 1000)),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxAttempts - nextCount),
      retryAfterSeconds: 0,
    };
  });

  return tx();
}

export function clearRateLimit(key: string): void {
  const { sqlite } = getWriteDb();
  sqlite.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
}
