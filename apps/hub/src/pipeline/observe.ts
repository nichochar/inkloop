import type { Hub } from "../context.ts";
import { addEvent, eventStmt, getItem, transition, type InkRow } from "../db.ts";
import { boxStartsReview, startReview } from "../ink.ts";

/**
 * Inspect a stored sidecar. Empty: recorded, nothing else. Ink: the item is
 * `annotating`. Done box marked: a review starts, but only the first time
 * (before the item is done or reviewed). A forced Done always starts one.
 */
export async function observeInk(hub: Hub, itemId: string, sha256: string): Promise<void> {
  const ink = await hub.env.DB.prepare(`SELECT * FROM ink WHERE item_id = ?1 AND sha256 = ?2`).bind(itemId, sha256).first<InkRow>();
  if (!ink || ink.state !== "pending") return;
  const item = await getItem(hub, itemId);
  if (!item || item.status === "cancelled") return;

  const insp = await hub.env.PRESS.inspectInk({ itemId, markSha256: sha256 });
  const state = insp.status === "empty" ? "empty" : insp.done ? "done" : "ink";
  const detail =
    state === "empty" ? "no ink" : `ink on pages ${insp.pagesWithInk.join(", ")}${insp.done ? "; Done box marked" : ""}`;
  const [upd] = await hub.env.DB.batch([
    hub.env.DB.prepare(
      `UPDATE ink SET state = ?1, pages_with_ink = ?2, inspected_at = ?3
        WHERE item_id = ?4 AND sha256 = ?5 AND state = 'pending'
        RETURNING force_done_via`,
    ).bind(state, JSON.stringify(insp.pagesWithInk), hub.now(), itemId, sha256),
    eventStmt(hub, itemId, "ink.inspected", `${sha256.slice(0, 12)}: ${detail}`, true),
  ]);
  const row = upd?.results[0] as { force_done_via: InkRow["force_done_via"] } | undefined;
  // Another run got here first and owns the follow-up.
  if (!row) return;

  // An explicit Done (plugin button, POST /done) always counts.
  if (row.force_done_via) await startReview(hub, item, sha256, row.force_done_via);
  else if (state === "done" && boxStartsReview(item.status)) await startReview(hub, item, sha256, "done_box");
  else if (state !== "empty" && !boxStartsReview(item.status)) {
    // Ink keeps accumulating on the tablet, and the ticked box stays ticked:
    // a later save must not review and deliver everything again.
    await addEvent(hub, itemId, "ink.after_review", "ink changed after Done; send Done again (plugin or POST /done) for a new review");
  } else if (state === "ink") await transition(hub, itemId, ["rendered", "delivered"], "annotating", detail);
}
