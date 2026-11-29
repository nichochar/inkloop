import { z } from "zod";
import { b64, b64Decode, hmacSha256 } from "../lib/crypto.ts";
import { defineSink, type SinkResult } from "./types.ts";

const Options = z.object({
  type: z.literal("webhook"),
  url: z.url().refine((u) => u.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u), {
    message: "webhook url must be https (http only for localhost)",
  }),
});

const TIMEOUT_MS = 10_000;

/**
 * Standard Webhooks signing key: `whsec_<base64>` decodes to raw key bytes;
 * any other string is used as UTF-8 bytes.
 */
function signingKey(secret: string): Uint8Array {
  return secret.startsWith("whsec_") ? b64Decode(secret.slice("whsec_".length)) : new TextEncoder().encode(secret);
}

/** `v1,<base64 HMAC-SHA256 of "id.timestamp.body">` per standardwebhooks.com. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  return `v1,${b64(await hmacSha256(signingKey(secret), `${id}.${timestamp}.${body}`))}`;
}

/** Signed POST with links to the review. `webhook-id` is the delivery id, stable across retries. */
export const webhookSink = defineSink({
  type: "webhook",
  options: Options,
  async deliver(ctx, review, item, target): Promise<SinkResult> {
    const secret = ctx.hub.env.WEBHOOK_SECRET;
    if (!secret) return { ok: false, retryable: false, error: "WEBHOOK_SECRET is not configured" };
    const id = ctx.delivery.id;
    const timestamp = Math.floor(ctx.hub.now() / 1000);
    const body = JSON.stringify({
      type: "inkloop.review.ready",
      timestamp: new Date(ctx.hub.now()).toISOString(),
      data: {
        item_id: item.id,
        doc_id: item.doc_id,
        review_id: review.review_id,
        title: item.title,
        profile: item.profile,
        thread_key: item.thread_key,
        context: review.context ?? null,
        annotations: review.annotations.length,
        links: ctx.links,
      },
    });
    let res: Response;
    try {
      res = await ctx.hub.deps.fetch(target.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "inkloop-hub",
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": await signWebhook(secret, id, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      return { ok: false, retryable: true, error: `webhook request failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    await res.body?.cancel();
    if (res.ok) return { ok: true, receipt: { status: res.status } };
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
    return { ok: false, retryable, error: `webhook answered HTTP ${res.status}` };
  },
});
