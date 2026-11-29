import type { ItemStatus, ItemView } from "@inkloop/core";
import { bool, intOption, itemId, oneOf, type Command } from "../command.ts";
import { age, json, table, truncate } from "../format.ts";
import { PROFILES } from "./send.ts";

export const STATUSES = [
  "received",
  "rendered",
  "delivered",
  "annotating",
  "done",
  "reviewed",
  "failed",
  "cancelled",
] as const satisfies readonly ItemStatus[];

const MEANING: Record<string, string> = {
  received: "accepted; waiting to be typeset",
  rendered: "typeset; waiting to be put on the tablet",
  delivered: "on the tablet, waiting for the pen",
  annotating: "ink seen, but no Done yet: tick a Done box on any page (or run inkloop done)",
  done: "Done signalled; the review is being built",
  reviewed: "review ready",
  failed: "failed",
  cancelled: "cancelled",
};

/** Stages the hub moves through by itself; sitting in one this long means something is stuck. */
const STUCK_AFTER_MS: Record<string, number> = {
  received: 10 * 60_000,
  rendered: 15 * 60_000,
  done: 30 * 60_000,
};

export function explain(item: ItemView, now: number): string[] {
  const lines: string[] = [];
  const last = item.events?.at(-1);
  const since = last?.at ?? item.updated_at;
  lines.push(`${item.status} for ${age(since, now)}: ${MEANING[item.status] ?? item.status}`);
  if (item.status === "failed") {
    const why = item.error ?? last?.detail;
    if (why) lines.push(`why: ${why}`);
  }
  const limit = STUCK_AFTER_MS[item.status];
  if (limit !== undefined && now - Date.parse(since) > limit) {
    lines.push(
      `looks stuck: the hub retries every 5 minutes; run inkloop doctor to check the hub${last?.detail ? ` (last: ${last.type}: ${last.detail})` : ""}`,
    );
  }
  for (const d of item.deliveries ?? []) {
    if (d.state !== "sent") {
      lines.push(`sink ${d.sink}: ${d.state} after ${d.attempts} attempt${d.attempts === 1 ? "" : "s"}${d.error ? `: ${d.error}` : ""}`);
    }
  }
  return lines;
}

export const status: Command = {
  name: "status",
  summary: "Show where an item is, and why it is stuck",
  positionals: 1,
  options: { json: { type: "boolean" } },
  help: `Usage: inkloop status <item-id> [--json]

Shows the item's status, what it is waiting for, sink deliveries and the event trail.
  --json   Print the hub's item view (with events and deliveries)`,
  async run({ values, positionals }, ctx) {
    const id = itemId(positionals[0]!);
    const hub = await ctx.hub();
    const item = await hub.json<ItemView>("GET", `/v1/items/${id}`);
    if (bool(values, "json")) return ctx.io.stdout(json(item));
    const now = ctx.io.now();
    const facts = [
      ["title", item.title],
      ["status", explain(item, now).join("\n" + " ".repeat(10))],
      ["profile", `${item.profile}, kind ${item.kind}${item.pages ? `, ${item.pages} page${item.pages === 1 ? "" : "s"}` : ""}, revision ${item.revision}`],
      ["doc", item.doc_id + (item.device_filename ? `  (${item.device_filename})` : "")],
      ...(item.thread_key ? [["thread", item.thread_key]] : []),
      ...(item.review_id ? [["review", `${item.review_id}: inkloop review ${item.id}`]] : []),
      ...(item.deliveries?.length
        ? [["sinks", item.deliveries.map((d) => `${d.sink} ${d.state}`).join(", ")]]
        : []),
    ];
    let out = `${item.id}\n` + facts.map(([k, v]) => `  ${k!.padEnd(8)}${v}`).join("\n") + "\n";
    if (item.events?.length) {
      out += "  events\n";
      out += table(item.events.map((e) => [`    ${age(e.at, now)} ago`, e.type, e.detail ?? ""])) + "\n";
    }
    ctx.io.stdout(out);
  },
};

export const list: Command = {
  name: "list",
  summary: "List recent items",
  positionals: 0,
  options: {
    status: { type: "string" },
    profile: { type: "string" },
    limit: { type: "string", short: "n" },
    json: { type: "boolean" },
  },
  help: `Usage: inkloop list [--status <s>] [--profile review|read] [--limit N] [--json]

Lists your items, newest first: id, status, profile, age, title.
  --status <s>    ${STATUSES.join(" | ")}
  --profile <p>   review | read
  --limit, -n N   1-200 (default 20)
  --json          Print the hub response`,
  async run({ values }, ctx) {
    const st = oneOf(values, "status", STATUSES);
    const profile = oneOf(values, "profile", PROFILES);
    const limit = intOption(values, "limit", 1, 200) ?? 20;
    const hub = await ctx.hub();
    const res = await hub.json<{ items: ItemView[]; next_before: number | null }>("GET", "/v1/items", {
      query: { status: st, profile, limit: String(limit) },
    });
    if (bool(values, "json")) return ctx.io.stdout(json(res));
    if (res.items.length === 0) return ctx.io.stderr("No items.\n");
    const now = ctx.io.now();
    const rows = [
      ["ID", "STATUS", "PROFILE", "AGE", "TITLE"],
      ...res.items.map((i) => [i.id, i.status, i.profile, age(i.created_at, now), truncate(i.title, 200)]),
    ];
    ctx.io.stdout(table(rows, ctx.io.columns) + "\n");
  },
};

export const done: Command = {
  name: "done",
  summary: "Finish an item using the ink seen so far",
  positionals: 1,
  options: { json: { type: "boolean" } },
  help: `Usage: inkloop done <item-id> [--json]

Same as ticking the Done box: builds the review from the latest ink the hub has seen.
Fails if no ink has been seen yet.`,
  async run({ values, positionals }, ctx) {
    const id = itemId(positionals[0]!);
    const hub = await ctx.hub();
    const res = await hub.json<{ id: string; review_id: string | null; state: string }>("POST", `/v1/items/${id}/done`);
    if (bool(values, "json")) return ctx.io.stdout(json(res));
    ctx.io.stdout(
      res.state === "ready" && res.review_id
        ? `${id}  review ${res.review_id} ready: inkloop review ${id}\n`
        : `${id}  done (${res.state}); the review is being built, usually within minutes\n`,
    );
  },
};

export const cancel: Command = {
  name: "cancel",
  summary: "Cancel an item that has no review yet",
  positionals: 1,
  options: { json: { type: "boolean" } },
  help: `Usage: inkloop cancel <item-id> [--json]

Stops processing. The PDF already on the tablet is left there.`,
  async run({ values, positionals }, ctx) {
    const id = itemId(positionals[0]!);
    const hub = await ctx.hub();
    const res = await hub.json<{ id: string; status: string }>("POST", `/v1/items/${id}/cancel`);
    if (bool(values, "json")) return ctx.io.stdout(json(res));
    ctx.io.stdout(`${res.id}  ${res.status}\n`);
  },
};
