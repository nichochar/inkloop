import { keys, newReviewId, sha256Hex, type ItemStatus } from "@inkloop/core";
import type { Hub } from "./context.ts";
import { eventStmt, transition, type InkRow, type ItemRow, type ReviewRow } from "./db.ts";
import { enqueue } from "./pipeline/jobs.ts";

export type DoneVia = "done_box" | "plugin" | "api";

/** Statuses from which an explicit Done (plugin, API) starts a review. */
const DONE_FROM: readonly ItemStatus[] = ["rendered", "delivered", "annotating", "done", "reviewed", "failed"];

/**
 * A ticked Done box is an edge, not a level: it starts a review only while the
 * item has not been finished yet. Afterwards the box stays ticked in every
 * later save, so only an explicit Done may start another review.
 */
export function boxStartsReview(status: ItemStatus): boolean {
  return status !== "done" && status !== "reviewed" && status !== "cancelled";
}

export interface InkOptions {
  via: "dropbox" | "plugin";
  path?: string | null;
  rev?: string | null;
  /** The plugin's Done button: finish the item with this ink. */
  forceDone?: "plugin" | "api";
}

/**
 * Store a sidecar and queue its inspection. Identical bytes are recorded once
 * (keyed by sha256), so rescans and repeated uploads are harmless.
 */
export async function recordInk(
  hub: Hub,
  item: ItemRow,
  bytes: Uint8Array,
  opts: InkOptions,
): Promise<{ sha256: string; isNew: boolean; done?: DoneResult }> {
  const sha256 = await sha256Hex(bytes);
  const key = keys.mark(item.id, sha256);
  if (!(await hub.env.ARTIFACTS.head(key))) await hub.env.ARTIFACTS.put(key, bytes);
  const [ins] = await hub.env.DB.batch([
    hub.env.DB.prepare(
      `INSERT OR IGNORE INTO ink (item_id, sha256, bytes, via, device_path, device_rev, observed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(item.id, sha256, bytes.byteLength, opts.via, opts.path ?? null, opts.rev ?? null, hub.now()),
    eventStmt(hub, item.id, "ink.received", `${bytes.byteLength} bytes via ${opts.via} (${sha256.slice(0, 12)})`, true),
  ]);
  const isNew = (ins?.meta.changes ?? 0) > 0;
  if (opts.forceDone) return { sha256, isNew, done: await requestDone(hub, item, opts.forceDone, sha256) };
  if (isNew) await enqueue(hub, { type: "ink.observed", itemId: item.id, sha256 });
  return { sha256, isNew };
}

export type DoneResult =
  | { state: "no_ink" }
  | { state: "cancelled" }
  | { state: "pending"; review_id: string | null }
  | { state: "ready"; review_id: string };

/**
 * Finish an item with the given (or latest) ink. Idempotent: asking twice for
 * the same ink returns the same review.
 */
export async function requestDone(hub: Hub, item: ItemRow, via: "plugin" | "api", sha256?: string): Promise<DoneResult> {
  if (item.status === "cancelled") return { state: "cancelled" };
  const ink = sha256
    ? await hub.env.DB.prepare(`SELECT * FROM ink WHERE item_id = ?1 AND sha256 = ?2`).bind(item.id, sha256).first<InkRow>()
    : await hub.env.DB.prepare(`SELECT * FROM ink WHERE item_id = ?1 ORDER BY observed_at DESC, rowid DESC LIMIT 1`)
        .bind(item.id)
        .first<InkRow>();
  if (!ink) return { state: "no_ink" };

  if (ink.state === "pending" || ink.state === "failed") {
    // The inspection decides; it reads force_done_via when it finishes.
    const res = await hub.env.DB.prepare(
      `UPDATE ink SET force_done_via = ?1, state = 'pending', error = NULL
        WHERE item_id = ?2 AND sha256 = ?3 AND state IN ('pending', 'failed')`,
    )
      .bind(via, item.id, ink.sha256)
      .run();
    if (res.meta.changes > 0) {
      await enqueue(hub, { type: "ink.observed", itemId: item.id, sha256: ink.sha256 });
      return { state: "pending", review_id: null };
    }
    // The inspection finished in between: fall through and start the review here.
  }
  return startReview(hub, item, ink.sha256, via);
}

/** Create (or revive) the review for this ink, move the item to `done`, queue interpretation. */
export async function startReview(hub: Hub, item: ItemRow, sha256: string, doneVia: DoneVia): Promise<DoneResult> {
  const db = hub.env.DB;
  const existing = await db.prepare(`SELECT * FROM reviews WHERE item_id = ?1 AND mark_sha256 = ?2`).bind(item.id, sha256).first<ReviewRow>();
  if (existing?.state === "ready") return { state: "ready", review_id: existing.id };

  let reviewId: string;
  if (existing) {
    reviewId = existing.id;
    if (existing.state === "failed") {
      await db.batch([
        db.prepare(`UPDATE reviews SET state = 'pending', error = NULL, updated_at = ?1 WHERE id = ?2 AND state = 'failed'`).bind(
          hub.now(),
          reviewId,
        ),
        eventStmt(hub, item.id, "review.restarted", reviewId, true),
      ]);
    }
  } else {
    reviewId = newReviewId();
    await db.batch([
      db.prepare(
        `INSERT OR IGNORE INTO reviews (id, item_id, mark_sha256, done_via, state, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5)`,
      ).bind(reviewId, item.id, sha256, doneVia, hub.now()),
      eventStmt(hub, item.id, "review.started", `${reviewId} (done via ${doneVia})`, true),
    ]);
    // A concurrent caller may have won the insert; use its row.
    const row = await db.prepare(`SELECT id FROM reviews WHERE item_id = ?1 AND mark_sha256 = ?2`).bind(item.id, sha256).first<{ id: string }>();
    reviewId = row!.id;
  }
  await transition(hub, item.id, DONE_FROM, "done", `done via ${doneVia}`);
  await enqueue(hub, { type: "interpret", itemId: item.id, reviewId });
  return { state: "pending", review_id: reviewId };
}
