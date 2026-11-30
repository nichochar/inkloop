import { DOCUMENT_CONTRACT, Kind, Profile, REVIEW_RULES, sha256Hex, ItemStatus, keys, type Review, type Transcription } from "@inkloop/core";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Hub } from "../context.ts";
import { HttpError } from "../lib/http.ts";
import { b64 } from "../lib/crypto.ts";
import type { Principal } from "../api/auth.ts";
import { cancelItem, getItemDetail, listItems, loadReview, parseSubmit, reviewSummary, submitItem, submitView } from "../api/items.ts";
import { reviewFilePath } from "../links.ts";

/**
 * The MCP server: five tools over the same functions the HTTP API handlers
 * call (src/api/items.ts), so validation, scopes, limits and idempotency are
 * identical. Built fresh for every request (stateless; see endpoint.ts).
 */

export const SERVER_INFO = { name: "inkloop", title: "inkloop", version: "0.1.0" } as const;

export const INSTRUCTIONS = `inkloop sends documents to Nicholas's Supernote e-ink tablet. He reads them and writes on them with a pen, then the hub turns his handwriting into a structured review you can act on.

## Rules
${REVIEW_RULES}

## Writing a document for the tablet
${DOCUMENT_CONTRACT}

## Tools
- send_to_tablet: markdown (preferred), plain text, or a public URL (a web page or a PDF, which the hub fetches). Give a title. Put whatever you will need to resume later (repo, PR, branch, task) in context: it comes back with the review. Use the same thread_key for a revision of something sent before.
- get_review: when the user says he has reviewed an item. Read the summary first. Ask for crops="uncertain" to see the handwriting behind every reading that is not high confidence.
- get_status and list_items: where an item is and why; finding an id the user did not give you.
- cancel_item: withdraw an item that should no longer be reviewed.`;

/** Images returned by one get_review call, and their total size: enough for a full review, small enough for any client. */
export const MAX_CROP_IMAGES = 20;
export const MAX_CROP_BYTES = 5 * 1024 * 1024;

const ITEM_ID = z.string().regex(/^itm_[A-Za-z0-9]+$/, "an item id looks like itm_3f9c2a1b7e0d4c5a6b7c").describe("The full item id, itm_...");

function text(s: string): { type: "text"; text: string } {
  return { type: "text", text: s };
}

/** Errors from the shared functions become tool errors the model can read and relay. */
function toolError(e: unknown): CallToolResult {
  if (!(e instanceof HttpError)) throw e;
  let msg = `${e.code}: ${e.message}`;
  if (e.status === 429) msg += `. Tell the user to try again in ${e.details.retry_after ?? 60} s; do not retry in a loop.`;
  else if (e.status === 404 && e.code === "not_found") msg += ". Check the id; items sent by another hub token may not be visible to this connection.";
  else if (e.status === 403) msg += ". This connection's token lacks that permission.";
  else if (Array.isArray(e.details.issues)) msg += "\n" + (e.details.issues as { path: string; message: string }[]).map((i) => `- ${i.path || "(arguments)"}: ${i.message}`).join("\n");
  else if (Array.isArray(e.details.valid)) msg += `. Valid sinks: ${(e.details.valid as string[]).join(", ") || "none configured"}.`;
  return { isError: true, content: [text(msg)] };
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return toolError(e);
  }
}

/** Crops to send with a review: all, or those behind any reading that is not certain. */
export function selectCrops(review: Review, which: "none" | "uncertain" | "all"): string[] {
  if (which === "none") return [];
  if (which === "all") return [...review.artifacts.crops];
  const out = new Set<string>();
  for (const a of review.annotations) {
    const unsure = a.confidence !== "high" || (a.note && a.note.confidence !== "high") || (a.target.quote !== undefined && !a.target.quote_verified);
    if (unsure) out.add(a.crop);
  }
  for (const f of review.fields) {
    if (f.crop && ((f.answer && f.answer.confidence !== "high") || f.state === "ambiguous")) out.add(f.crop);
  }
  for (const u of review.unclassified) out.add(u.crop);
  return [...out].filter((c) => review.artifacts.crops.includes(c));
}

/** A reading in a crop label: the text, its LaTeX when it has maths, and the confidence. */
function readAs(t: Transcription): string {
  if (t.text === null) return `illegible (${t.confidence})`;
  return `${JSON.stringify(t.text)}${t.latex ? `, as LaTeX ${JSON.stringify(t.latex)}` : ""} (${t.confidence})`;
}

/** One line saying what a crop shows, so the model can match image to entry. */
export function cropLabel(review: Review, crop: string): string {
  const a = review.annotations.find((x) => x.crop === crop);
  if (a) {
    const note = a.note ? `; note read as ${readAs(a.note)}` : "";
    return `Crop ${crop}: annotation ${a.id}, ${a.kind}, intent ${a.intent} (${a.confidence})${note}`;
  }
  const f = review.fields.find((x) => x.crop === crop);
  if (f) {
    const ans = f.answer ? `; answer read as ${readAs(f.answer)}` : "";
    return `Crop ${crop}: field ${f.field_id} "${f.label}"${f.state ? `, ${f.state}` : ""}${ans}`;
  }
  const u = review.unclassified.find((x) => x.crop === crop);
  if (u) return `Crop ${crop}: unclassified ink on page ${u.page}`;
  return `Crop ${crop}`;
}

function relTime(iso: string): string {
  return iso.replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

export function buildServer(hub: Hub, p: Principal): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  server.registerTool(
    "send_to_tablet",
    {
      title: "Send to tablet",
      description: `Send a document to Nicholas's e-ink tablet for a handwritten review. Returns at once with an item id; the review takes hours or days. After sending, tell the user the full item id (itm_...) and end your turn: never wait or poll.

Give exactly one of markdown, text or url. Markdown must follow the tablet's contract:
${DOCUMENT_CONTRACT}

Sending identical arguments again returns the first item instead of a second copy, so a retry is safe.`,
      inputSchema: z.object({
        title: z.string().min(1).max(200).optional().describe("Short title shown in the tablet's file list. Give one for markdown and text; for a url the page's own title is used."),
        markdown: z.string().optional().describe("The document, as GitHub-flavoured markdown following the contract above (at most 512 KiB)."),
        text: z.string().optional().describe("Plain text, when the content is not markdown."),
        url: z.string().optional().describe("A public http(s) URL of a web page or a PDF; the hub fetches it. The only way to send a PDF."),
        kind: Kind.optional().describe("plan, explainer, diff, questionnaire or document for something you wrote; article or email for reading material."),
        profile: Profile.optional().describe('"review" (default for markdown and text): you get a structured review to act on. "read" (default for url): reading material whose notes are filed for him.'),
        context: z.record(z.string(), z.unknown()).optional().describe("Any JSON object you will need to resume (repo, pr, branch, task). Returned untouched with the review. At most 16 KB."),
        thread_key: z.string().max(200).optional().describe("Links revisions of the same document, e.g. owner/repo#123. Reuse it when sending a new version."),
        reply_to: z.array(z.string()).optional().describe("Names of sinks configured on the hub that should also receive the review. Usually omit: get_review always works."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (args) =>
      guard(async () => {
        const parsed = parseSubmit(args);
        // Like the CLI: the idempotency key is a hash of everything sent.
        const key = "mcp-" + (await sha256Hex(JSON.stringify(args))).slice(0, 40);
        const result = await submitItem(hub, p, parsed, key);
        const view = submitView(hub, result);
        const head = result.duplicate
          ? `Already sent earlier with identical arguments: ${view.id} (doc ${view.doc_id}, status ${view.status}). No second copy was made.${
              view.status === "cancelled" || view.status === "failed" ? " To send a new copy, change the title (for example add the date)." : ""
            }`
          : `Sent to the tablet as ${view.id} (doc ${view.doc_id}, status ${view.status}).`;
        return {
          content: [
            text(
              `${head}\nThe review takes hours or days. Tell the user the item id ${view.id} now and end your turn; do not wait or poll. When the user says he has reviewed it, call get_review with this id.`,
            ),
          ],
          structuredContent: { ...view },
        };
      }),
  );

  server.registerTool(
    "get_review",
    {
      title: "Get review",
      description: `Fetch the handwritten review of an item once Nicholas has finished it. Returns the paste-ready summary (read it first), then the structured review as JSON: annotations with kind, intent, the quoted text and source lines he marked, his notes as model readings with confidence, checkbox and answer fields, and unclassified ink.

Readings of handwriting are guesses; the crop image is ground truth. Set crops to "uncertain" to receive, as images, the crops behind every reading that is not high confidence plus all unclassified ink, or "all" for every crop. If there is no review yet, say so and stop: do not poll.`,
      inputSchema: z.object({
        id: ITEM_ID,
        crops: z.enum(["none", "uncertain", "all"]).default("none").describe('Handwriting crops to include as images: "none" (default), "uncertain" (recommended when acting on the review), or "all".'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ id, crops }) =>
      guard(async () => {
        let loaded;
        try {
          loaded = await loadReview(hub, p, id);
        } catch (e) {
          if (e instanceof HttpError && e.code === "no_review") {
            const status = String(e.details.status ?? "unknown");
            return {
              content: [text(`No review yet for ${id} (status ${status}). Reviews take hours; tell the user it is not ready and stop. Do not poll.`)],
              structuredContent: { ready: false, id, status },
            };
          }
          throw e;
        }
        const { item, review, links } = loaded;
        const summary = await reviewSummary(hub, p, id);
        const content: CallToolResult["content"] = [
          text(`Review ${review.review_id} of ${item.id} "${review.doc.title}" (revision ${review.doc.revision}).\n\n${summary}`),
          text(`Structured review (inkloop.review.v2):\n${JSON.stringify(review)}`),
        ];
        const wanted = selectCrops(review, crops);
        const omitted: string[] = [];
        let bytes = 0;
        let images = 0;
        for (const name of wanted) {
          if (images >= MAX_CROP_IMAGES) {
            omitted.push(name);
            continue;
          }
          const obj = await hub.env.ARTIFACTS.get(keys.itemPrefix(item.id) + reviewFilePath(item.id, item.review_id, `crops/${name}`));
          if (!obj) continue;
          const data = new Uint8Array(await obj.arrayBuffer());
          if (bytes + data.byteLength > MAX_CROP_BYTES) {
            omitted.push(name);
            continue;
          }
          bytes += data.byteLength;
          images++;
          content.push(text(cropLabel(review, name)), { type: "image", data: b64(data), mimeType: "image/png" });
        }
        if (omitted.length) {
          content.push(text(`${omitted.length} more crop(s) not included (limit ${MAX_CROP_IMAGES} images or ${MAX_CROP_BYTES / 1024 / 1024} MB per call): ${omitted.join(", ")}. Links: ${omitted.map((n) => links.crops[n]).join(" ")}`));
        }
        if (crops === "none" && review.artifacts.crops.length) {
          content.push(text(`${review.artifacts.crops.length} crop(s) available. Call again with crops="uncertain" to see the handwriting behind uncertain readings.`));
        }
        return {
          content,
          structuredContent: { ready: true, id: item.id, review_id: review.review_id, review, links, crops_included: wanted.filter((n) => !omitted.includes(n)) },
        };
      }),
  );

  server.registerTool(
    "get_status",
    {
      title: "Get item status",
      description: "Where an item is (received, rendered, delivered, annotating, done, reviewed, failed, cancelled), why it is stuck if it is, its event trail and sink deliveries. One call answers the question; do not poll.",
      inputSchema: z.object({ id: ITEM_ID }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ id }) =>
      guard(async () => {
        const v = await getItemDetail(hub, p, id);
        const lines = [
          `${v.id} "${v.title}": ${v.status}${v.pages ? `, ${v.pages} pages` : ""}${v.review_id ? `, review ${v.review_id} ready (get_review)` : ""}`,
          `kind ${v.kind}, profile ${v.profile}, revision ${v.revision}${v.thread_key ? `, thread ${v.thread_key}` : ""}, created ${relTime(v.created_at)}`,
        ];
        if (v.error) lines.push(`error: ${v.error}`);
        if (v.events?.length) lines.push("", "events:", ...v.events.slice(-12).map((e) => `- ${relTime(e.at)} ${e.type}${e.detail ? `: ${e.detail}` : ""}`));
        if (v.deliveries?.length) lines.push("", "deliveries:", ...v.deliveries.map((d) => `- ${d.sink}: ${d.state} (${d.attempts} attempts)${d.error ? `: ${d.error}` : ""}`));
        return { content: [text(lines.join("\n"))], structuredContent: { ...v } };
      }),
  );

  server.registerTool(
    "list_items",
    {
      title: "List items",
      description: "Recent items, newest first, with id, status and title. Use it to find an item id the user did not give you.",
      inputSchema: z.object({
        status: ItemStatus.optional().describe("Only items in this status."),
        profile: Profile.optional().describe("Only review or read items."),
        limit: z.number().int().min(1).max(100).default(20).describe("How many (default 20, at most 100)."),
        before: z.number().int().nonnegative().optional().describe("Paging: the next_before value of the previous call."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ status, profile, limit, before }) =>
      guard(async () => {
        const r = await listItems(hub, p, { status: status ?? null, profile: profile ?? null, limit, before: before ?? null });
        const lines = r.items.map((i) => `- ${i.id} [${i.status}] ${i.title} (${i.kind}, ${relTime(i.created_at)})`);
        if (!lines.length) lines.push("No items.");
        if (r.next_before !== null) lines.push(`More: call again with before=${r.next_before}.`);
        return { content: [text(lines.join("\n"))], structuredContent: { items: r.items, next_before: r.next_before } };
      }),
  );

  server.registerTool(
    "cancel_item",
    {
      title: "Cancel item",
      description: "Withdraw an item so it is no longer reviewed: nothing more is interpreted or delivered for it. The PDF already on the tablet stays there. Only when the user asks.",
      inputSchema: z.object({ id: ITEM_ID }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id }) =>
      guard(async () => {
        const r = await cancelItem(hub, p, id);
        return { content: [text(`${r.id} is cancelled.`)], structuredContent: { ...r } };
      }),
  );

  return server;
}
