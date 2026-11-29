import { OPEN_STATUSES } from "@inkloop/shared";
import { HttpError } from "./http";

/** Limits from the design doc (§4 "Other credentials"). */
export const LIMITS = {
  markdownMaxBytes: 512 * 1024,
  requestMaxBytes: 640 * 1024, // JSON envelope around the 512 KB markdown
  titleMaxChars: 200,
  sourceMaxBytes: 4 * 1024,
  submitsPerTokenPerDay: 20,
  openTicketsPerToken: 10,
  tokenRequestsPerMinute: 60,
  ipRequestsPerMinute: 120,
  webhookPerIpPerMinute: 60,
  webhookMaxBytes: 64 * 1024,
} as const;

/**
 * Fixed-window counter in D1. Returns the count after increment; throws 429
 * when it exceeds `limit`. (Cloudflare's Rate Limiting binding is a later
 * option; D1 keeps this testable locally and strongly consistent.)
 */
export async function hit(db: D1Database, bucket: string, limit: number, windowMs: number, now: number): Promise<number> {
  const windowStart = now - (now % windowMs);
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(bucket, windowStart)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  if (count > limit) {
    const retry = Math.ceil((windowStart + windowMs - now) / 1000);
    throw new HttpError(429, "rate_limited", `rate limit exceeded (${limit} per ${windowMs / 1000}s)`, {
      retry_after: retry,
    });
  }
  return count;
}

export async function checkSubmitQuota(db: D1Database, tokenId: string, now: number): Promise<void> {
  const day = await db
    .prepare(`SELECT COUNT(*) AS n FROM tickets WHERE token_id = ?1 AND created_at > ?2`)
    .bind(tokenId, now - 24 * 3600 * 1000)
    .first<{ n: number }>();
  if ((day?.n ?? 0) >= LIMITS.submitsPerTokenPerDay) {
    throw new HttpError(429, "daily_quota", `at most ${LIMITS.submitsPerTokenPerDay} submits per token per 24 h`, {
      retry_after: 3600,
    });
  }
  const placeholders = OPEN_STATUSES.map((_, i) => `?${i + 2}`).join(", ");
  const open = await db
    .prepare(`SELECT COUNT(*) AS n FROM tickets WHERE token_id = ?1 AND status IN (${placeholders})`)
    .bind(tokenId, ...OPEN_STATUSES)
    .first<{ n: number }>();
  if ((open?.n ?? 0) >= LIMITS.openTicketsPerToken) {
    throw new HttpError(429, "too_many_open", `at most ${LIMITS.openTicketsPerToken} open tickets per token`);
  }
}
