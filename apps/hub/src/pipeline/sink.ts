import { keys, Review } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { clip, eventStmt, getItem, type DeliveryRow } from "../db.ts";
import { PermanentError, RetryLater } from "../errors.ts";
import { reviewLinks } from "../links.ts";
import { SINKS } from "../sinks/index.ts";

/** Links sent to sinks stay valid long enough for a slow consumer. */
export const SINK_LINK_TTL_S = 24 * 3600;
/** How long one consumer holds a delivery: longer than any sink call chain (Notion appends included). */
export const SINK_LEASE_MS = 5 * 60_000;
/** A retry message may arrive a moment before the stored next-attempt time. */
const EARLY_SLACK_MS = 2_000;

/**
 * Take the delivery for this consumer: pending, no live lease, and its
 * next-attempt time reached. Duplicate messages (queue redelivery, cron
 * re-enqueue, a retry racing the original) find nothing to claim and stop.
 */
async function claim(hub: Hub, deliveryId: string): Promise<DeliveryRow | null> {
  const now = hub.now();
  return hub.env.DB.prepare(
    `UPDATE deliveries SET lease_until = ?1, attempts = attempts + 1, updated_at = ?2
      WHERE id = ?3 AND state = 'pending'
        AND (lease_until IS NULL OR lease_until <= ?2)
        AND (next_attempt_at IS NULL OR next_attempt_at <= ?4)
      RETURNING *`,
  )
    .bind(now + SINK_LEASE_MS, now, deliveryId, now + EARLY_SLACK_MS)
    .first<DeliveryRow>();
}

/** Deliver one review to one sink. The delivery row tracks its own attempts, lease and outcome. */
export async function deliverToSink(hub: Hub, deliveryId: string): Promise<void> {
  const db = hub.env.DB;
  const delivery = await claim(hub, deliveryId);
  if (!delivery) return;
  const item = await getItem(hub, delivery.item_id);
  if (!item) return;
  if (item.status === "cancelled") throw new PermanentError("the item was cancelled");

  const target = hub.sinks[delivery.sink];
  const sink = target ? SINKS[target.type] : undefined;
  if (!target || !sink) throw new PermanentError(`sink "${delivery.sink}" is not configured`);
  const options = sink.options.parse(target);

  const obj = await hub.env.ARTIFACTS.get(keys.review(item.id, delivery.review_id));
  if (!obj) throw new Error(`review.json missing for ${delivery.review_id}`);
  const review = Review.parse(await obj.json());

  const result = await sink.deliver(
    {
      hub,
      delivery,
      links: await reviewLinks(hub, item.id, delivery.review_id, SINK_LINK_TTL_S),
      async readReviewFile(name) {
        const o = await hub.env.ARTIFACTS.get(keys.reviewPrefix(item.id, delivery.review_id) + name);
        return o ? new Uint8Array(await o.arrayBuffer()) : null;
      },
      async saveProgress(receipt) {
        await db.prepare(`UPDATE deliveries SET receipt = ?1, updated_at = ?2 WHERE id = ?3`).bind(JSON.stringify(receipt), hub.now(), deliveryId).run();
      },
    },
    review,
    item,
    { ...options, name: delivery.sink },
  );

  if (result.ok) {
    await db.batch([
      db.prepare(
        `UPDATE deliveries SET state = 'sent', receipt = ?1, error = NULL, lease_until = NULL, updated_at = ?2 WHERE id = ?3 AND state = 'pending'`,
      ).bind(
        result.receipt ? JSON.stringify(result.receipt) : null,
        hub.now(),
        deliveryId,
      ),
      eventStmt(hub, item.id, "delivery.sent", delivery.sink, true),
    ]);
    return;
  }
  const error = clip(result.error ?? "sink reported failure");
  if (result.retryable && result.retryAfterSeconds) throw new RetryLater(error, result.retryAfterSeconds);
  if (result.retryable) throw new Error(error);
  throw new PermanentError(error);
}

/** Give the delivery back after a transient failure; the retry may run from `delaySeconds` on. */
export async function releaseDelivery(hub: Hub, deliveryId: string, error: string, delaySeconds: number): Promise<void> {
  const now = hub.now();
  await hub.env.DB.prepare(`UPDATE deliveries SET error = ?1, lease_until = NULL, next_attempt_at = ?2, updated_at = ?3 WHERE id = ?4 AND state = 'pending'`)
    .bind(clip(error), now + delaySeconds * 1000, now, deliveryId)
    .run();
}

/** Final state for a delivery that will not be retried. */
export async function failDelivery(hub: Hub, deliveryId: string, error: string): Promise<void> {
  const db = hub.env.DB;
  const d = await db.prepare(`SELECT item_id, sink FROM deliveries WHERE id = ?1`).bind(deliveryId).first<{ item_id: string; sink: string }>();
  if (!d) return;
  await db.batch([
    db.prepare(`UPDATE deliveries SET state = 'failed', error = ?1, lease_until = NULL, updated_at = ?2 WHERE id = ?3 AND state = 'pending'`).bind(
      clip(error),
      hub.now(),
      deliveryId,
    ),
    eventStmt(hub, d.item_id, "delivery.failed", `${d.sink}: ${error}`, true),
  ]);
}
