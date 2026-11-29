import type { Kind, Profile, SubmitResponse } from "@inkloop/core";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { bool, list, oneOf, str, type Command, type Values } from "../command.ts";
import { CliError, usageError } from "../errors.ts";
import { json } from "../format.ts";

/** Mirrors `@inkloop/core` (a test keeps them equal); copied so the CLI loads no zod at runtime. */
export const MAX_SOURCE_BYTES = 512 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_CONTEXT_BYTES = 16 * 1024;
export const KINDS = ["plan", "explainer", "diff", "questionnaire", "article", "email", "document"] as const satisfies readonly Kind[];
export const PROFILES = ["review", "read"] as const satisfies readonly Profile[];

type ContentType = "markdown" | "text" | "html" | "pdf";

const EXTENSIONS: Record<string, ContentType> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".html": "html",
  ".htm": "html",
  ".pdf": "pdf",
};

export type Input =
  | { kind: "file"; path: string; name: string; contentType: ContentType; bytes: Uint8Array }
  | { kind: "stdin"; contentType: "markdown"; bytes: Uint8Array }
  | { kind: "url"; url: string };

/**
 * Something an agent wrote (markdown, plain text) is sent for a review;
 * something to read (a web page, HTML, a PDF) gets the read profile.
 */
export function defaultProfile(input: Input): Profile {
  if (input.kind === "url") return "read";
  return input.contentType === "markdown" || input.contentType === "text" ? "review" : "read";
}

export interface SubmitMeta {
  title?: string;
  kind?: Kind;
  profile: Profile;
  reply_to?: string[];
  context?: Record<string, unknown>;
  thread_key?: string;
  source_label?: string;
}

/**
 * The same document with the same options sent twice yields the same key, so
 * the hub returns the first item instead of printing it again. Every option is
 * hashed, not only content and title: the hub rejects a reused key whose
 * request differs, and changing `--reply-to` is a deliberate new send.
 */
export function idempotencyKey(input: Input, meta: SubmitMeta): string {
  const content =
    input.kind === "url" ? `url:${input.url}` : `sha256:${createHash("sha256").update(input.bytes).digest("hex")}`;
  const canonical = JSON.stringify({
    v: 1,
    content,
    type: input.kind === "url" ? "url" : input.contentType,
    title: meta.title ?? null,
    kind: meta.kind ?? null,
    profile: meta.profile,
    reply_to: [...new Set(meta.reply_to ?? [])].sort(),
    context: meta.context ? sortKeys(meta.context) : null,
    thread_key: meta.thread_key ?? null,
    source_label: meta.source_label ?? null,
  });
  return "cli-" + createHash("sha256").update(canonical).digest("hex").slice(0, 40);
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** `--context-json` first, then each `--context key=value` on top; values are JSON when they parse. */
export function parseContext(values: Values): Record<string, unknown> | undefined {
  let ctx: Record<string, unknown> | undefined;
  const rawJson = str(values, "context-json");
  if (rawJson !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw usageError("--context-json is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw usageError("--context-json must be a JSON object");
    ctx = { ...(parsed as Record<string, unknown>) };
  }
  for (const pair of list(values, "context")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw usageError(`--context needs key=value, got: ${pair}`);
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Plain strings (owner/repo, branch names) are the common case.
    }
    ctx = { ...ctx, [key]: value };
  }
  if (ctx && Buffer.byteLength(JSON.stringify(ctx)) > MAX_CONTEXT_BYTES) {
    throw usageError(`context is larger than ${MAX_CONTEXT_BYTES / 1024} KiB`);
  }
  return ctx;
}

export async function readInput(arg: string, cwd: string, readStdin: () => Promise<Uint8Array>): Promise<Input> {
  if (arg === "-") {
    const bytes = await readStdin();
    checkBytes("markdown", bytes, "stdin");
    return { kind: "stdin", contentType: "markdown", bytes };
  }
  if (/^https?:\/\//i.test(arg)) {
    try {
      new URL(arg);
    } catch {
      throw usageError(`not a valid URL: ${arg}`);
    }
    return { kind: "url", url: arg };
  }
  const contentType = EXTENSIONS[extname(arg).toLowerCase()];
  if (!contentType) {
    throw usageError(`cannot send ${basename(arg)}: use a .md, .markdown, .txt, .html, .htm or .pdf file, an http(s) URL, or - for stdin`);
  }
  const path = resolve(cwd, arg);
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw usageError(code === "ENOENT" ? `no such file: ${arg}` : `cannot read ${arg}: ${(e as Error).message}`);
  }
  checkBytes(contentType, bytes, arg);
  return { kind: "file", path, name: basename(path), contentType, bytes };
}

function checkBytes(type: ContentType, bytes: Uint8Array, label: string): void {
  if (bytes.byteLength === 0) throw usageError(`${label} is empty`);
  const max = type === "pdf" ? MAX_PDF_BYTES : MAX_SOURCE_BYTES;
  if (bytes.byteLength > max) {
    const what = type === "pdf" ? "PDFs" : "text documents";
    throw usageError(`${label} is ${mib(bytes.byteLength)}; the hub accepts ${what} up to ${mib(max)}`);
  }
  if (type === "pdf" && Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") {
    throw usageError(`${label} does not look like a PDF (no %PDF- header)`);
  }
}

const mib = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MiB` : `${Math.ceil(n / 1024)} KiB`);

function checkLength(v: string | undefined, flag: string, max: number): string | undefined {
  if (v !== undefined && (v.length === 0 || v.length > max)) throw usageError(`--${flag} must be 1-${max} characters`);
  return v;
}

export const send: Command = {
  name: "send",
  summary: "Send a document, URL or stdin markdown to the tablet",
  positionals: 1,
  options: {
    title: { type: "string" },
    kind: { type: "string" },
    profile: { type: "string" },
    "reply-to": { type: "string", multiple: true },
    context: { type: "string", multiple: true },
    "context-json": { type: "string" },
    thread: { type: "string" },
    "source-label": { type: "string" },
    "idempotency-key": { type: "string" },
    json: { type: "boolean" },
  },
  help: `Usage: inkloop send <file | url | -> [options]

Sends a document to the tablet. Prints: <item id>  <doc id>  <status>

Input
  file.md, .markdown, .txt, .html, .htm, .pdf   sent as that type (text up to 512 KiB, PDF up to 20 MiB)
  https://...                                   the hub fetches the page
  -                                             markdown read from stdin

Options
  --title <t>              Title on the tablet (default: first heading or file name)
  --kind <k>               ${KINDS.join(" | ")}
  --profile <p>            review | read. Default: review for markdown and .txt
                           (an agent wants feedback), read for URLs, HTML and PDFs
  --reply-to <sink>        Where the review goes (repeatable), e.g. github_pr_comment.
                           Default: the hub's route for the profile. Pull always works.
  --context key=value      Returned with the review (repeatable). Values that parse
                           as JSON are JSON (pr=12 is a number), others are strings
  --context-json <json>    A JSON object; --context pairs are applied on top
  --thread <key>           Links revisions of the same document, e.g. owner/repo#12
  --source-label <s>       Free-form origin shown in listings
  --idempotency-key <k>    Default: a hash of the content and every option above, so
                           an accidental double send returns the first item. Pass a
                           new key to send identical content again. URLs are deduped
                           by the hub on the normalised URL instead.
  --json                   Print the full hub response`,
  async run({ values, positionals }, ctx) {
    const kind = oneOf(values, "kind", KINDS);
    const explicitProfile = oneOf(values, "profile", PROFILES);
    const title = checkLength(str(values, "title"), "title", 200);
    const thread = checkLength(str(values, "thread"), "thread", 200);
    const sourceLabel = checkLength(str(values, "source-label"), "source-label", 300);
    const replyTo = list(values, "reply-to").flatMap((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
    const context = parseContext(values);
    const explicitKey = str(values, "idempotency-key");
    if (explicitKey !== undefined && !/^[\x21-\x7e]{1,200}$/.test(explicitKey)) {
      throw usageError("--idempotency-key must be 1-200 printable ASCII characters without spaces");
    }
    const input = await readInput(positionals[0]!, ctx.io.cwd, ctx.io.readStdin);
    const hub = await ctx.hub();

    const meta: SubmitMeta = {
      profile: explicitProfile ?? defaultProfile(input),
      ...(title !== undefined && { title }),
      ...(kind !== undefined && { kind }),
      ...(replyTo.length > 0 && { reply_to: replyTo }),
      ...(context !== undefined && { context }),
      ...(thread !== undefined && { thread_key: thread }),
      ...(sourceLabel !== undefined && { source_label: sourceLabel }),
    };
    // The hub dedupes URLs on the normalised URL and ignores the key for them.
    const headers: Record<string, string> =
      input.kind === "url" ? {} : { "idempotency-key": explicitKey ?? idempotencyKey(input, meta) };

    let res: SubmitResponse;
    if (input.kind === "file") {
      // Multipart keeps PDFs out of base64 (a third smaller) and lets the hub use the file name.
      const form = new FormData();
      for (const [k, v] of Object.entries(meta)) {
        if (k === "reply_to") for (const s of v as string[]) form.append("reply_to", s);
        else if (k === "context") form.append("context", JSON.stringify(v));
        else form.append(k, String(v));
      }
      form.append("file", new Blob([input.bytes as Uint8Array<ArrayBuffer>]), input.name);
      res = await hub.json<SubmitResponse>("POST", "/v1/items", { body: form, headers, timeoutMs: 300_000 });
    } else {
      const content = input.kind === "url" ? { url: input.url } : { markdown: Buffer.from(input.bytes).toString("utf8") };
      res = await hub.json<SubmitResponse>("POST", "/v1/items", { json: { ...meta, ...content }, headers, timeoutMs: 120_000 });
    }
    if (!res || typeof res.id !== "string") throw new CliError("the hub accepted the document but sent no item id");

    if (bool(values, "json")) ctx.io.stdout(json(res));
    else ctx.io.stdout(`${res.id}  ${res.doc_id}  ${res.status}${res.duplicate ? `  (already sent: ${input.kind === "url" ? "same URL" : "same content and options"})` : ""}\n`);
  },
};
