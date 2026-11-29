import type { ContentType, ItemStatus, ItemView, Kind, Profile } from "@inkloop/core";
import type { Hub } from "./context.ts";

export interface ItemRow {
  id: string;
  doc_id: string;
  title: string;
  kind: Kind;
  profile: Profile;
  status: ItemStatus;
  revision: number;
  thread_key: string | null;
  source: string;
  source_label: string | null;
  content_type: ContentType;
  reply_to: string;
  context: string | null;
  owner_token_id: string | null;
  device_filename: string | null;
  delivered_via: "dropbox" | "plugin" | null;
  pages: number | null;
  review_id: string | null;
  error: string | null;
  attempts: number;
  created_at: number;
  updated_at: number;
  title_derived: 0 | 1;
  source_url: string | null;
  requeues: number;
}

export interface InkRow {
  item_id: string;
  sha256: string;
  bytes: number;
  via: "dropbox" | "plugin";
  device_path: string | null;
  device_rev: string | null;
  state: "pending" | "empty" | "ink" | "done" | "failed";
  pages_with_ink: string | null;
  force_done_via: "plugin" | "api" | null;
  error: string | null;
  observed_at: number;
  inspected_at: number | null;
  requeues: number;
  touched_at: number | null;
}

export interface ReviewRow {
  id: string;
  item_id: string;
  mark_sha256: string;
  done_via: "done_box" | "plugin" | "api";
  state: "pending" | "ready" | "failed";
  error: string | null;
  created_at: number;
  updated_at: number;
  lease_until: number | null;
  requeues: number;
}

export interface DeliveryRow {
  id: string;
  item_id: string;
  review_id: string;
  sink: string;
  state: "pending" | "sent" | "failed";
  attempts: number;
  receipt: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  lease_until: number | null;
  next_attempt_at: number | null;
  requeues: number;
}

/** Errors are stored and shown; keep them short and single-line-ish. */
export function clip(s: string, n = 1000): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function getItem(hub: Hub, id: string): Promise<ItemRow | null> {
  return hub.env.DB.prepare(`SELECT * FROM items WHERE id = ?1`).bind(id).first<ItemRow>();
}

export function getItemByDocId(hub: Hub, docId: string): Promise<ItemRow | null> {
  return hub.env.DB.prepare(`SELECT * FROM items WHERE doc_id = ?1`).bind(docId).first<ItemRow>();
}

/**
 * An events row. With `ifChanged`, it is only written when the previous
 * statement in the same batch changed a row, so a compare-and-set and its
 * trail entry stay consistent under repeats.
 */
export function eventStmt(hub: Hub, itemId: string, type: string, detail?: string | null, ifChanged = false): D1PreparedStatement {
  const sql = ifChanged
    ? `INSERT INTO events (item_id, at, type, detail) SELECT ?1, ?2, ?3, ?4 WHERE changes() > 0`
    : `INSERT INTO events (item_id, at, type, detail) VALUES (?1, ?2, ?3, ?4)`;
  return hub.env.DB.prepare(sql).bind(itemId, hub.now(), type, detail == null ? null : clip(detail));
}

export async function addEvent(hub: Hub, itemId: string, type: string, detail?: string | null): Promise<void> {
  await eventStmt(hub, itemId, type, detail).run();
}

/** Columns a transition may set alongside the status. */
type ItemPatch = Partial<Pick<ItemRow, "title" | "pages" | "device_filename" | "delivered_via" | "review_id" | "error">>;

/**
 * Compare-and-set of an item's status, with its event row, in one D1
 * transaction. The event is only written when the update matched, so
 * concurrent or repeated handlers leave exactly one trail entry.
 * Returns whether this call made the transition.
 */
export async function transition(
  hub: Hub,
  itemId: string,
  from: readonly ItemStatus[],
  to: ItemStatus,
  detail: string | null,
  patch: ItemPatch = {},
): Promise<boolean> {
  const cols = Object.keys(patch) as (keyof ItemPatch)[];
  const sets = cols.map((c, i) => `${c} = ?${i + 5}`);
  const fromList = from.map((_, i) => `?${i + 5 + cols.length}`).join(", ");
  const update = hub.env.DB.prepare(
    `UPDATE items SET status = ?1, updated_at = ?2, attempts = 0, requeues = 0${to === "failed" ? "" : ", error = NULL"}${sets.length ? ", " + sets.join(", ") : ""}
      WHERE id = ?3 AND status <> ?4 AND status IN (${fromList})`,
  ).bind(to, hub.now(), itemId, to, ...cols.map((c) => patch[c] ?? null), ...from);
  const event = eventStmt(hub, itemId, `status.${to}`, detail, true);
  const [res] = await hub.env.DB.batch([update, event]);
  return (res?.meta.changes ?? 0) > 0;
}

/** Mark an item failed unless it already reached a terminal status. */
export function failItem(hub: Hub, itemId: string, error: string): Promise<boolean> {
  const from: ItemStatus[] = ["received", "rendered", "delivered", "annotating", "done"];
  return transition(hub, itemId, from, "failed", error, { error: clip(error) });
}

export async function kvGet(hub: Hub, key: string): Promise<string | null> {
  const row = await hub.env.DB.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function kvSet(hub: Hub, key: string, value: string | null): Promise<void> {
  if (value === null) {
    await hub.env.DB.prepare(`DELETE FROM kv WHERE key = ?1`).bind(key).run();
    return;
  }
  await hub.env.DB.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, value, hub.now())
    .run();
}

/** Counter in `kv` (rejected mail, skipped files): visible in /healthz-style queries without storing content. */
export async function kvIncr(hub: Hub, key: string): Promise<void> {
  await hub.env.DB.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?1, '1', ?2)
     ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at`,
  )
    .bind(key, hub.now())
    .run();
}

const iso = (ms: number) => new Date(ms).toISOString();

export async function itemView(hub: Hub, row: ItemRow, detail: boolean): Promise<ItemView> {
  const view: ItemView = {
    id: row.id,
    doc_id: row.doc_id,
    title: row.title,
    kind: row.kind,
    profile: row.profile,
    status: row.status,
    revision: row.revision,
    thread_key: row.thread_key,
    source: row.source,
    source_label: row.source_label,
    pages: row.pages,
    device_filename: row.device_filename,
    error: row.error,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    review_id: row.review_id,
  };
  if (!detail) return view;
  const [events, deliveries] = await hub.env.DB.batch([
    hub.env.DB.prepare(`SELECT at, type, detail FROM events WHERE item_id = ?1 ORDER BY id`).bind(row.id),
    hub.env.DB.prepare(`SELECT sink, state, attempts, error FROM deliveries WHERE item_id = ?1 ORDER BY created_at, sink`).bind(row.id),
  ]);
  view.events = (events!.results as { at: number; type: string; detail: string | null }[]).map((e) => ({
    at: iso(e.at),
    type: e.type,
    ...(e.detail ? { detail: e.detail } : {}),
  }));
  view.deliveries = deliveries!.results as NonNullable<ItemView["deliveries"]>;
  return view;
}
