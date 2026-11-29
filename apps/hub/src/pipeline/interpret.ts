import { keys, LayoutMap, newDeliveryId, type InterpretInput } from "@inkloop/core";
import { modelsConfig, type Hub } from "../context.ts";
import { eventStmt, getItem, type ItemRow, type ReviewRow } from "../db.ts";
import { PermanentError } from "../errors.ts";
import { cropBatches } from "./crops.ts";
import { enqueue } from "./jobs.ts";

/** How long one consumer holds a review: a queue consumer's wall-clock limit. */
export const REVIEW_LEASE_MS = 15 * 60_000;

async function readBytes(hub: Hub, key: string): Promise<Uint8Array> {
  const obj = await hub.env.ARTIFACTS.get(key);
  if (!obj) throw new Error(`missing artifact ${key}`);
  return new Uint8Array(await obj.arrayBuffer());
}

/** Sinks for an item: its `reply_to` when non-empty, else the profile's route. Pull needs no row. */
export function resolveSinks(hub: Hub, item: ItemRow): string[] {
  const replyTo = JSON.parse(item.reply_to) as string[];
  return [...new Set(replyTo.length ? replyTo : hub.routes[item.profile])];
}

/**
 * done -> reviewed: press analyses the ink, `buildReview` (injected) turns it
 * into a Review, the hub stores review.json / summary.md / notes.md and fans
 * out one delivery per sink.
 */
export async function interpret(hub: Hub, itemId: string, reviewId: string): Promise<void> {
  const db = hub.env.DB;
  const item = await getItem(hub, itemId);
  if (!item || item.status === "cancelled") return;
  // One builder at a time: model calls are paid for, and a second run would
  // rewrite review files after sinks have read them.
  const now0 = hub.now();
  const review = await db
    .prepare(
      `UPDATE reviews SET lease_until = ?1, updated_at = ?2
        WHERE id = ?3 AND item_id = ?4 AND state = 'pending' AND (lease_until IS NULL OR lease_until <= ?2)
        RETURNING *`,
    )
    .bind(now0 + REVIEW_LEASE_MS, now0, reviewId, itemId)
    .first<ReviewRow>();
  if (!review) return;

  const layoutParsed = LayoutMap.safeParse(JSON.parse(new TextDecoder().decode(await readBytes(hub, keys.layout(itemId)))));
  if (!layoutParsed.success) throw new PermanentError(`layout.json is invalid: ${layoutParsed.error.message}`);
  const regions = await hub.env.PRESS.analyzeInk({ itemId, reviewId, markSha256: review.mark_sha256 });

  const input: InterpretInput = {
    item: {
      id: item.id,
      docId: item.doc_id,
      title: item.title,
      kind: item.kind,
      profile: item.profile,
      revision: item.revision,
      ...(item.thread_key ? { threadKey: item.thread_key } : {}),
      ...(item.context ? { context: JSON.parse(item.context) as unknown } : {}),
    },
    reviewId,
    doneVia: review.done_via,
    layout: layoutParsed.data,
    regions,
    models: modelsConfig(hub),
    now: new Date(hub.now()),
    loadOverview: (page) => readBytes(hub, keys.overview(itemId, reviewId, page)),
    makeCrops: async (crops) => {
      // Press refuses oversized calls; one at a time keeps its memory flat.
      for (const batch of cropBatches(crops)) await hub.env.PRESS.crop({ itemId, reviewId, markSha256: review.mark_sha256, crops: batch });
    },
    loadCrop: (name) => readBytes(hub, keys.crop(itemId, reviewId, name)),
  };
  const result = await hub.deps.buildReview(input);

  const json = { httpMetadata: { contentType: "application/json; charset=utf-8" } };
  const md = { httpMetadata: { contentType: "text/markdown; charset=utf-8" } };
  await Promise.all([
    hub.env.ARTIFACTS.put(keys.review(itemId, reviewId), JSON.stringify(result.review, null, 2), json),
    hub.env.ARTIFACTS.put(keys.summary(itemId, reviewId), result.summaryMd, md),
    hub.env.ARTIFACTS.put(keys.notes(itemId, reviewId), result.notesMd, md),
  ]);

  const wanted = resolveSinks(hub, item);
  const sinks = wanted.filter((s) => hub.sinks[s]);
  const dropped = wanted.filter((s) => !hub.sinks[s]);
  const now = hub.now();
  // A review is stale when a newer one exists for the item (an explicit Done
  // after it): it is kept, but neither becomes current nor delivers.
  const newer = `EXISTS (SELECT 1 FROM reviews r WHERE r.item_id = ?2 AND r.rowid > (SELECT rowid FROM reviews WHERE id = ?1))`;
  const cancelled = `EXISTS (SELECT 1 FROM items WHERE id = ?2 AND status = 'cancelled')`;
  const [mark] = await db.batch([
    db.prepare(`UPDATE reviews SET state = 'ready', lease_until = NULL, updated_at = ?1 WHERE id = ?2 AND state = 'pending'`).bind(now, reviewId),
    eventStmt(hub, itemId, "review.ready", `${reviewId}: ${result.review.annotations.length} annotations, ${result.review.generator.mode}`, true),
    db.prepare(
      `UPDATE items SET status = 'reviewed', review_id = ?1, updated_at = ?3, attempts = 0, error = NULL
        WHERE id = ?2 AND status IN ('done', 'reviewed') AND NOT ${newer}`,
    ).bind(reviewId, itemId, now),
    eventStmt(hub, itemId, "status.reviewed", reviewId, true),
    db.prepare(`INSERT INTO events (item_id, at, type, detail) SELECT ?2, ?3, 'review.superseded', ?1 WHERE ${newer}`).bind(reviewId, itemId, now),
    db.prepare(`INSERT INTO events (item_id, at, type, detail) SELECT ?2, ?3, 'delivery.skipped', 'item cancelled' WHERE ${cancelled} AND ?1 IS NOT NULL`).bind(
      sinks.length ? reviewId : null,
      itemId,
      now,
    ),
    ...(dropped.length ? [eventStmt(hub, itemId, "delivery.skipped", `sinks no longer configured: ${dropped.join(", ")}`)] : []),
    ...sinks.map((sink) =>
      db.prepare(
        `INSERT OR IGNORE INTO deliveries (id, item_id, review_id, sink, state, created_at, updated_at)
         SELECT ?3, ?2, ?1, ?4, 'pending', ?5, ?5 WHERE NOT ${newer} AND NOT ${cancelled}`,
      ).bind(reviewId, itemId, newDeliveryId(), sink, now),
    ),
  ]);
  if ((mark?.meta.changes ?? 0) === 0) return;
  const pending = await db
    .prepare(`SELECT id FROM deliveries WHERE review_id = ?1 AND state = 'pending'`)
    .bind(reviewId)
    .all<{ id: string }>();
  await enqueue(hub, ...pending.results.map((d) => ({ type: "sink" as const, deliveryId: d.id })));
}
