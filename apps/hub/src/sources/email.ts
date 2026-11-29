import PostalMime, { addressParser, type Attachment, type Email } from "postal-mime";
import { MAX_PDF_BYTES, MAX_SOURCE_BYTES, sha256Hex, type ContentType, type Kind, type Profile } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { kvIncr } from "../db.ts";
import { createItem } from "../intake.ts";
import { b64 } from "../lib/crypto.ts";
import type { Source } from "./types.ts";

/**
 * Mail to in@<domain> (Cloudflare Email Routing -> this Worker). Accepted only
 * when Cloudflare's own Authentication-Results says `dmarc=pass` and the header
 * From is on `email.allow_from`. `in+review@` / `in+read@` pick the profile.
 */

export const MAX_EMAIL_BYTES = 25 * 1024 * 1024;
const INLINE_IMAGE_MAX = 100 * 1024;
const INLINE_TOTAL_MAX = 300 * 1024;
const LOCAL_PART = "in";

const enc = new TextEncoder();

/** Rejected mail is counted, never stored. */
async function reject(message: ForwardableEmailMessage, hub: Hub, reason: string, text: string): Promise<boolean> {
  message.setReject(text);
  await kvIncr(hub, `email.rejected.${reason}`);
  return true;
}

/** Profile from a plus-tag on the envelope recipient; null when the address is not ours. */
export function profileFor(to: string): Profile | null {
  const local = to.split("@")[0]?.toLowerCase() ?? "";
  const [base, tag] = local.split("+", 2) as [string, string | undefined];
  if (base !== LOCAL_PART) return null;
  return tag === "review" ? "review" : "read";
}

/**
 * The domain DMARC passed for, from the first Authentication-Results header
 * (the one Cloudflare added at its edge; any further ones came with the
 * message and cannot be trusted). Null unless that header is Cloudflare's and
 * carries `dmarc=pass` with a `header.from=`.
 */
export function dmarcPassDomain(email: Email): string | null {
  const first = email.headers.find((h) => h.key === "authentication-results");
  if (!first) return null;
  const [authserv, ...results] = first.value.split(";");
  if (authserv?.trim().split(/\s+/)[0]?.toLowerCase() !== "mx.cloudflare.net") return null;
  const dmarc = results.find((r) => /^\s*dmarc=pass\b/i.test(r));
  const domain = dmarc && /\bheader\.from=([^\s;()]+)/i.exec(dmarc)?.[1];
  return domain ? domain.toLowerCase().replace(/\.$/, "") : null;
}

/**
 * The sender, when the message has exactly one From header naming exactly one
 * address. A second header or a second address is how spoofed mail slips a
 * trusted name past a single-address check.
 */
export function singleFrom(email: Email): string | null {
  const froms = email.headers.filter((h) => h.key === "from");
  if (froms.length !== 1) return null;
  const parsed = addressParser(froms[0]!.value);
  if (parsed.length !== 1) return null;
  const only = parsed[0]!;
  if (only.group || !only.address || !/^[^@\s]+@[^@\s]+$/.test(only.address)) return null;
  return only.address.toLowerCase();
}

export function cleanSubject(s: string | undefined): string {
  const t = (s ?? "").replace(/^(\s*(re|fwd?|fw|aw|wg|tr)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
  return t.slice(0, 200) || "Untitled email";
}

function bytesOf(a: Attachment): Uint8Array {
  if (typeof a.content === "string") return enc.encode(a.content);
  return a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content);
}

const ATTACHMENT_TYPES: Record<string, ContentType> = { pdf: "pdf", md: "markdown", markdown: "markdown", txt: "text", html: "html", htm: "html" };

function attachmentType(a: Attachment): ContentType | null {
  const ext = a.filename?.includes(".") ? a.filename.slice(a.filename.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ATTACHMENT_TYPES[ext]) return ATTACHMENT_TYPES[ext]!;
  if (a.mimeType === "application/pdf") return "pdf";
  return null;
}

/** Replace `cid:` image references with data URIs while small; drop the rest. */
export function inlineCidImages(html: string, attachments: Attachment[]): string {
  const byCid = new Map<string, Attachment>();
  for (const a of attachments) if (a.contentId) byCid.set(a.contentId.replace(/^<|>$/g, "").toLowerCase(), a);
  let budget = INLINE_TOTAL_MAX;
  return html.replace(/<img\b[^>]*?\bsrc\s*=\s*(["'])cid:([^"']+)\1[^>]*>/gi, (tag, q: string, cid: string) => {
    const a = byCid.get(cid.trim().toLowerCase());
    if (!a || !a.mimeType.startsWith("image/")) return "";
    const bytes = bytesOf(a);
    if (bytes.byteLength > INLINE_IMAGE_MAX || bytes.byteLength > budget) return "";
    budget -= bytes.byteLength;
    return tag.replace(`${q}cid:${cid}${q}`, `${q}data:${a.mimeType};base64,${b64(bytes)}${q}`);
  });
}

interface Part {
  title: string;
  kind: Kind;
  contentType: ContentType;
  body: Uint8Array;
}

/** What an accepted message turns into: each PDF, each text-like attachment, and the body when there are no PDFs. */
export function partsOf(email: Email): Part[] {
  const parts: Part[] = [];
  const referenced = new Set<Attachment>();
  const html = email.html ? inlineCidImages(email.html, email.attachments) : undefined;
  if (email.html) {
    for (const a of email.attachments) {
      if (a.contentId && email.html.toLowerCase().includes(`cid:${a.contentId.replace(/^<|>$/g, "").toLowerCase()}`)) referenced.add(a);
    }
  }
  let pdfs = 0;
  for (const a of email.attachments) {
    if (referenced.has(a)) continue;
    const type = attachmentType(a);
    if (!type) continue;
    const body = bytesOf(a);
    const max = type === "pdf" ? MAX_PDF_BYTES : MAX_SOURCE_BYTES;
    if (body.byteLength === 0 || body.byteLength > max) continue;
    if (type === "pdf" && new TextDecoder().decode(body.subarray(0, 5)) !== "%PDF-") continue;
    if (type === "pdf") pdfs++;
    const name = (a.filename ?? "attachment").replace(/\.[^.]+$/, "").trim() || "attachment";
    parts.push({ title: name.slice(0, 200), kind: "document", contentType: type, body });
  }
  if (pdfs === 0) {
    const title = cleanSubject(email.subject);
    const htmlBytes = html ? enc.encode(html) : null;
    if (htmlBytes && htmlBytes.byteLength <= MAX_SOURCE_BYTES) {
      parts.unshift({ title, kind: "email", contentType: "html", body: htmlBytes });
    } else if (email.text?.trim()) {
      let text = enc.encode(email.text);
      if (text.byteLength > MAX_SOURCE_BYTES) text = enc.encode(new TextDecoder().decode(text.subarray(0, MAX_SOURCE_BYTES - 64)) + "\n\n[message truncated]\n");
      parts.unshift({ title, kind: "email", contentType: "text", body: text });
    }
  }
  return parts;
}

export const emailSource: Source = {
  name: "email",

  async email(message, hub) {
    const profile = profileFor(message.to);
    if (!profile) return false;
    if (message.rawSize > MAX_EMAIL_BYTES) return reject(message, hub, "too_large", "message too large for inkloop (max 25 MiB)");

    const email = await PostalMime.parse(message.raw, { attachmentEncoding: "arraybuffer" });
    const from = singleFrom(email);
    if (!from) return reject(message, hub, "from", "exactly one From address is required");
    // DMARC must have passed for the very domain the allowlisted address is in;
    // an organisational-domain match is not accepted.
    const domain = dmarcPassDomain(email);
    if (!domain) return reject(message, hub, "dmarc", "sender not authenticated (DMARC)");
    if (domain !== from.slice(from.lastIndexOf("@") + 1)) return reject(message, hub, "dmarc", "DMARC passed for a different domain than From");
    const allowed = new Set(hub.config.email.allow_from.map((a) => a.toLowerCase()));
    if (!allowed.has(from)) return reject(message, hub, "sender", "sender not allowed");

    const parts = partsOf(email);
    if (parts.length === 0) return reject(message, hub, "empty", "nothing readable in this message");

    const messageId =
      email.messageId?.trim() || `sha256:${await sha256Hex(`${from}\n${email.date ?? ""}\n${email.subject ?? ""}\n${email.text ?? email.html ?? ""}`)}`;
    const context = {
      email: {
        message_id: email.messageId ?? null,
        references: email.references ?? null,
        in_reply_to: email.inReplyTo ?? null,
        from,
        subject: email.subject ?? null,
      },
    };
    for (const [i, part] of parts.entries()) {
      await createItem(hub, {
        source: "email",
        externalId: `${messageId}#${i}`,
        title: part.title,
        kind: part.kind,
        profile,
        contentType: part.contentType,
        body: part.body,
        replyTo: [],
        context,
        sourceLabel: `email from ${from}`,
        ownerTokenId: null,
      });
    }
    await kvIncr(hub, "email.accepted");
    return true;
  },
};
