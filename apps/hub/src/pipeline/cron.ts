import type { Hub } from "../context.ts";
import { eventStmt, failItem, getItem, type InkRow } from "../db.ts";
import { startReview } from "../ink.ts";
import { SOURCES } from "../sources/index.ts";
import { enqueue, type Job } from "./jobs.ts";
import { failDelivery } from "./sink.ts";
import { oauthCleanup } from "../oauth/tokens.ts";

/**
 * How long a row may sit in a state before the cron assumes its message was
 * lost. Each is longer than the whole retry budget (about 8 minutes of
 * backoff) plus a slow run, and retries bump `updated_at` (ink: `touched_at`),
 * so work that is merely backing off is not duplicated.
 */
export const STUCK_AFTER_MS = {
  received: 15 * 60_000,
  rendered: 15 * 60_000,
  ink: 15 * 60_000,
  review: 25 * 60_000,
  delivery: 15 * 60_000,
} as const;

const BATCH = 100;

/**
 * A step re-enqueued this many times without finishing is abandoned: its
 * handler keeps dying before it can record a failure (out of memory, killed
 * at the wall-clock limit), and looping forever helps nobody.
 */
export const MAX_REQUEUES = 3;
const gaveUp = (n: number) => `gave up: re-enqueued ${n} times without finishing (the step may be running out of memory or time)`;

/** Every 5 minutes: re-enqueue stuck work, finish half-applied Done signals, poll the device and sources. */
export async function runCron(hub: Hub): Promise<{ requeued: number }> {
  const db = hub.env.DB;
  const now = hub.now();
  const jobs: Job[] = [];
  const stmts: D1PreparedStatement[] = [];
  const failItems: string[] = [];

  const items = await db
    .prepare(
      `SELECT id, status, requeues FROM items
        WHERE (status = 'received' AND updated_at < ?1) OR (status = 'rendered' AND updated_at < ?2 AND ?3)
        ORDER BY updated_at LIMIT ${BATCH}`,
    )
    .bind(now - STUCK_AFTER_MS.received, now - STUCK_AFTER_MS.rendered, hub.config.device.delivery === "dropbox" ? 1 : 0)
    .all<{ id: string; status: string; requeues: number }>();
  for (const it of items.results) {
    if (it.requeues >= MAX_REQUEUES) {
      failItems.push(it.id);
      continue;
    }
    jobs.push({ type: it.status === "received" ? "render" : "deliver", itemId: it.id });
    stmts.push(db.prepare(`UPDATE items SET updated_at = ?1, requeues = requeues + 1 WHERE id = ?2`).bind(now, it.id));
    stmts.push(eventStmt(hub, it.id, "cron.requeue", `no progress; re-enqueued (${it.requeues + 1}/${MAX_REQUEUES})`));
  }

  const inks = await db
    .prepare(
      `SELECT ink.item_id, ink.sha256, ink.requeues FROM ink JOIN items ON items.id = ink.item_id
        WHERE ink.state = 'pending' AND COALESCE(ink.touched_at, ink.observed_at) < ?1 AND items.status <> 'cancelled'
        ORDER BY ink.observed_at LIMIT ${BATCH}`,
    )
    .bind(now - STUCK_AFTER_MS.ink)
    .all<{ item_id: string; sha256: string; requeues: number }>();
  for (const i of inks.results) {
    if (i.requeues >= MAX_REQUEUES) {
      stmts.push(
        db.prepare(`UPDATE ink SET state = 'failed', error = ?1 WHERE item_id = ?2 AND sha256 = ?3 AND state = 'pending'`).bind(gaveUp(i.requeues), i.item_id, i.sha256),
        eventStmt(hub, i.item_id, "ink.failed", `${i.sha256.slice(0, 12)}: ${gaveUp(i.requeues)}`),
      );
      continue;
    }
    jobs.push({ type: "ink.observed", itemId: i.item_id, sha256: i.sha256 });
    stmts.push(db.prepare(`UPDATE ink SET touched_at = ?1, requeues = requeues + 1 WHERE item_id = ?2 AND sha256 = ?3`).bind(now, i.item_id, i.sha256));
  }

  // A review held by a live lease is being built right now: leave it alone.
  const reviews = await db
    .prepare(
      `SELECT reviews.id, reviews.item_id, reviews.requeues FROM reviews JOIN items ON items.id = reviews.item_id
        WHERE reviews.state = 'pending' AND reviews.updated_at < ?1 AND (reviews.lease_until IS NULL OR reviews.lease_until < ?2)
          AND items.status <> 'cancelled'
        ORDER BY reviews.updated_at LIMIT ${BATCH}`,
    )
    .bind(now - STUCK_AFTER_MS.review, now)
    .all<{ id: string; item_id: string; requeues: number }>();
  for (const r of reviews.results) {
    if (r.requeues >= MAX_REQUEUES) {
      stmts.push(db.prepare(`UPDATE reviews SET state = 'failed', error = ?1, lease_until = NULL, updated_at = ?2 WHERE id = ?3 AND state = 'pending'`).bind(gaveUp(r.requeues), now, r.id));
      failItems.push(r.item_id);
      continue;
    }
    jobs.push({ type: "interpret", itemId: r.item_id, reviewId: r.id });
    stmts.push(db.prepare(`UPDATE reviews SET updated_at = ?1, requeues = requeues + 1 WHERE id = ?2`).bind(now, r.id));
  }

  // Deliveries waiting out a Retry-After, or held by a live lease, are not stuck.
  const deliveries = await db
    .prepare(
      `SELECT id, requeues FROM deliveries
        WHERE state = 'pending' AND COALESCE(next_attempt_at, updated_at) < ?1 AND updated_at < ?1 AND (lease_until IS NULL OR lease_until < ?2)
        ORDER BY updated_at LIMIT ${BATCH}`,
    )
    .bind(now - STUCK_AFTER_MS.delivery, now)
    .all<{ id: string; requeues: number }>();
  const failDeliveries: { id: string; requeues: number }[] = [];
  for (const d of deliveries.results) {
    if (d.requeues >= MAX_REQUEUES) {
      failDeliveries.push(d);
      continue;
    }
    jobs.push({ type: "sink", deliveryId: d.id });
    stmts.push(db.prepare(`UPDATE deliveries SET updated_at = ?1, requeues = requeues + 1 WHERE id = ?2`).bind(now, d.id));
  }

  if (stmts.length) await db.batch(stmts);
  for (const id of failItems) await failItem(hub, id, gaveUp(MAX_REQUEUES));
  for (const d of failDeliveries) await failDelivery(hub, d.id, gaveUp(d.requeues));

  await finishDoneSignals(hub);

  const requeued = jobs.length;
  jobs.push({ type: "device.poll" }, ...pollJobs());
  for (let i = 0; i < jobs.length; i += BATCH) await enqueue(hub, ...jobs.slice(i, i + BATCH));
  // Counters only need the current window.
  await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?1`).bind(now - 86_400_000).run();
  await oauthCleanup(hub);
  return { requeued };
}

/** One `source.poll` job per source that polls (optionally only those that watch Dropbox). */
export function pollJobs(onlyDropbox = false): Job[] {
  return SOURCES.filter((s) => s.poll && (!onlyDropbox || s.onDropboxChange)).map((s) => ({ type: "source.poll" as const, source: s.name }));
}

/**
 * An inspection that saw Done (or a forced Done) but died before the review row
 * was written would otherwise be lost: the ink is no longer pending.
 */
async function finishDoneSignals(hub: Hub): Promise<void> {
  const rows = await hub.env.DB.prepare(
    `SELECT ink.* FROM ink JOIN items ON items.id = ink.item_id
      WHERE ink.state IN ('ink', 'done', 'empty')
        AND (ink.force_done_via IS NOT NULL OR (ink.state = 'done' AND items.status NOT IN ('done', 'reviewed')))
        AND items.status <> 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.item_id = ink.item_id AND r.mark_sha256 = ink.sha256)
      LIMIT ${BATCH}`,
  ).all<InkRow>();
  for (const ink of rows.results) {
    const item = await getItem(hub, ink.item_id);
    if (item) await startReview(hub, item, ink.sha256, ink.force_done_via ?? "done_box");
  }
}
