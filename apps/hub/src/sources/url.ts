import { MAX_HTML_BYTES, MAX_PDF_BYTES, type ContentType, type Kind, type Profile } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { createItem, deriveTitle, findDuplicate, type IntakeResult } from "../intake.ts";

/**
 * The URL source: fetch a public page (HTML or PDF) and turn it into an item.
 * Used by `POST /v1/items {url}` and by `.url` / `.webloc` files in the inbox.
 */

const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
/** Browser-like, nothing personal: some sites refuse unknown agents. */
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

/** Why a URL was refused. `status` is the HTTP status the API answers with. */
export class UrlRejected extends Error {
  override name = "UrlRejected";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TRACKING = /^(utm_[a-z_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|mkt_tok|ref_src|s_cid)$/i;

/** Dedupe form of a URL: no fragment, no tracking parameters, sorted query, lowercase host. */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = "";
  for (const [k, v] of kept) u.searchParams.append(k, v);
  return u.toString();
}

function ipv4Private(parts: number[]): boolean {
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Expand an IPv6 literal (as normalised by the URL parser) to eight 16-bit groups. */
function ipv6Groups(host: string): number[] | null {
  let h = host.replace(/^\[|\]$/g, "");
  let tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (v4) {
    const p = v4[1]!.split(".").map(Number);
    tail = [(p[0]! << 8) | p[1]!, (p[2]! << 8) | p[3]!];
    h = h.slice(0, -v4[1]!.length) + "0:0";
  }
  const [head, rest] = h.split("::") as [string, string | undefined];
  const a = head ? head.split(":") : [];
  const b = rest !== undefined && rest !== "" ? rest.split(":") : [];
  const fill = rest !== undefined ? 8 - a.length - b.length : 0;
  const groups = [...a, ...Array(Math.max(0, fill)).fill("0"), ...b].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  if (tail.length) groups.splice(6, 2, ...tail);
  return groups;
}

/** Hosts the hub must never fetch: local names and non-public IP literals. */
export function isForbiddenHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h.startsWith("[")) {
    const g = ipv6Groups(h);
    if (!g) return true;
    const isZero = g.slice(0, 7).every((x) => x === 0);
    if (isZero && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
    if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
      return ipv4Private([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]); // IPv4-mapped
    }
    return false;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return ipv4Private(h.split(".").map(Number));
  // A single label never resolves to a public site.
  return !h.includes(".");
}

function checkUrl(u: URL): void {
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new UrlRejected(400, "bad_url", "only http and https URLs can be fetched");
  if (u.username || u.password) throw new UrlRejected(400, "bad_url", "URLs with credentials are refused");
  if (isForbiddenHost(u.hostname)) throw new UrlRejected(400, "forbidden_host", `refusing to fetch non-public host ${u.hostname}`);
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (Number(res.headers.get("content-length") ?? "0") > max) {
    await res.body?.cancel();
    throw new UrlRejected(413, "too_large", `the page is larger than ${max} bytes`);
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new UrlRejected(413, "too_large", `the page is larger than ${max} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

/** HTML is stored as UTF-8 whatever the page declared, so press reads one encoding. */
function toUtf8(bytes: Uint8Array, contentType: string): Uint8Array {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase();
  if (!charset || charset === "utf-8" || charset === "utf8") return bytes;
  try {
    return new TextEncoder().encode(new TextDecoder(charset).decode(bytes));
  } catch {
    return bytes;
  }
}

export interface Fetched {
  contentType: Extract<ContentType, "html" | "pdf">;
  body: Uint8Array;
  finalUrl: string;
}

/**
 * Fetch with every redirect hop re-validated and a 10 s deadline. HTML is
 * capped at MAX_HTML_BYTES (press enforces the post-extraction caps), PDFs at
 * MAX_PDF_BYTES.
 */
export async function fetchPage(hub: Hub, raw: string): Promise<Fetched> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlRejected(400, "bad_url", "not a valid URL");
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    checkUrl(url);
    let res: Response;
    try {
      res = await hub.deps.fetch(url.toString(), {
        redirect: "manual",
        signal,
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.1" },
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new UrlRejected(502, "fetch_failed", timedOut ? "the page did not answer within 10 s" : `could not fetch the page: ${String(e)}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      await res.body?.cancel();
      if (hop >= MAX_REDIRECTS) throw new UrlRejected(502, "too_many_redirects", `more than ${MAX_REDIRECTS} redirects`);
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new UrlRejected(502, "fetch_failed", `the page answered HTTP ${res.status}`);
    }
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    const mime = ct.split(";")[0]!.trim();
    if (mime === "text/html" || mime === "application/xhtml+xml") {
      return { contentType: "html", body: toUtf8(await readCapped(res, MAX_HTML_BYTES), ct), finalUrl: url.toString() };
    }
    if (mime === "application/pdf") {
      const body = await readCapped(res, MAX_PDF_BYTES);
      if (new TextDecoder().decode(body.subarray(0, 5)) !== "%PDF-") throw new UrlRejected(415, "not_a_pdf", "the response is not a PDF");
      return { contentType: "pdf", body, finalUrl: url.toString() };
    }
    await res.body?.cancel();
    throw new UrlRejected(415, "unsupported_content", `cannot read ${mime || "untyped"} content; only HTML pages and PDFs`);
  }
}

/** "example.com/path/to/page": short enough to print under a title. */
export function urlLabel(u: string): string {
  const url = new URL(u);
  return (url.host + (url.pathname === "/" ? "" : url.pathname)).slice(0, 300);
}

export interface UrlItemInput {
  url: string;
  source: string;
  /** Dedupe key within `source`. */
  externalId: string;
  ownerTokenId: string | null;
  title?: string;
  profile?: Profile;
  kind?: Kind;
  replyTo?: string[];
  context?: unknown;
  threadKey?: string;
  /** Shown under the title; defaults to the URL's host and path. */
  sourceLabel?: string;
}

/**
 * Fetch and store a URL as an item. A repeat of the same dedupe key returns
 * the existing item without fetching, unless that item was cancelled or failed.
 */
export async function ingestUrl(hub: Hub, input: UrlItemInput): Promise<IntakeResult> {
  const dup = await findDuplicate(hub, input.source, input.externalId);
  if (dup && dup.item.status !== "cancelled" && dup.item.status !== "failed") return dup;
  const page = await fetchPage(hub, input.url);
  const last = new URL(page.finalUrl).pathname.split("/").filter(Boolean).pop() ?? "";
  let fallback = last;
  try {
    fallback = decodeURIComponent(last);
  } catch {
    // Keep the raw segment.
  }
  fallback = fallback.replace(/\.(pdf|html?)$/i, "").trim();
  const title = input.title ?? deriveTitle(page.contentType, page.body, fallback || new URL(page.finalUrl).host);
  return createItem(hub, {
    source: input.source,
    externalId: input.externalId,
    replaceTerminal: true,
    title,
    titleDerived: input.title === undefined,
    sourceUrl: page.finalUrl,
    kind: input.kind ?? "article",
    profile: input.profile ?? "read",
    contentType: page.contentType,
    body: page.body,
    replyTo: input.replyTo ?? [],
    ...(input.context !== undefined ? { context: input.context } : {}),
    ...(input.threadKey ? { threadKey: input.threadKey } : {}),
    sourceLabel: input.sourceLabel ?? urlLabel(page.finalUrl),
    ownerTokenId: input.ownerTokenId,
  });
}
