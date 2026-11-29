import type { Hub } from "../context.ts";
import { HttpError } from "../lib/http.ts";

/** Per-minute and per-day ceilings. Generous for one person and a few agents; tight for a leaked token. */
export const LIMITS = {
  ipRequestsPerMinute: 300,
  tokenRequestsPerMinute: 120,
  submitsPerTokenPerDay: 300,
  webhookPerIpPerMinute: 60,
} as const;

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Fixed-window counter in D1 (ported from the prototype). Throws 429 with
 * `retry_after` once `limit` is exceeded within the window.
 */
export async function hit(hub: Hub, bucket: string, limit: number, windowMs: number): Promise<void> {
  const now = hub.now();
  const windowStart = now - (now % windowMs);
  const row = await hub.env.DB.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT (bucket) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`,
  )
    .bind(bucket, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 1) > limit) {
    throw new HttpError(429, "rate_limited", `rate limit exceeded (${limit} per ${windowMs / 1000} s)`, {
      retry_after: Math.ceil((windowStart + windowMs - now) / 1000),
    });
  }
}
