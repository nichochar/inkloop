import { z } from "zod";

export const Profile = z.enum(["review", "read"]);
export type Profile = z.infer<typeof Profile>;

/** A hint that selects template details. Unknown kinds are treated as "document". */
export const Kind = z.enum(["plan", "explainer", "diff", "questionnaire", "article", "email", "document"]);
export type Kind = z.infer<typeof Kind>;

export const ContentType = z.enum(["markdown", "html", "pdf", "text"]);
export type ContentType = z.infer<typeof ContentType>;

export const ItemStatus = z.enum([
  /** Accepted and stored; not yet typeset. */
  "received",
  /** PDF, page images and layout map exist. */
  "rendered",
  /** Handed to the device transport (in the Dropbox folder, or fetched by the plugin). */
  "delivered",
  /** Ink has been seen; no Done signal yet. */
  "annotating",
  /** Done was signalled; the review is being built. */
  "done",
  /** A review exists. Sink deliveries are tracked separately. */
  "reviewed",
  "failed",
  "cancelled",
]);
export type ItemStatus = z.infer<typeof ItemStatus>;

export const MAX_SOURCE_BYTES = 512 * 1024; // markdown, html, text
/** HTML fetched from a URL (pages carry scripts and markup); press extracts the article and holds its text to MAX_SOURCE_BYTES. */
export const MAX_HTML_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** JSON body of `POST /v1/items`. Exactly one of the content fields must be set. */
export const SubmitRequest = z
  .object({
    title: z.string().min(1).max(200).optional(),
    kind: Kind.optional(),
    profile: Profile.optional(),
    markdown: z.string().optional(),
    html: z.string().optional(),
    text: z.string().optional(),
    /** The hub fetches this and extracts the readable article. */
    url: z.string().url().optional(),
    pdf_base64: z.string().optional(),
    /** Names of configured sinks. Empty or absent: the profile's default route. */
    reply_to: z.array(z.string()).optional(),
    /** Opaque JSON returned with the review (session id, repo and PR number...). */
    context: z.record(z.string(), z.unknown()).optional(),
    /** Links revisions of the same thing. */
    thread_key: z.string().max(200).optional(),
    /** Free-form origin label, e.g. "github:owner/repo#12". */
    source_label: z.string().max(300).optional(),
  })
  .refine(
    (v) => [v.markdown, v.html, v.text, v.url, v.pdf_base64].filter((x) => x !== undefined).length === 1,
    { message: "set exactly one of markdown, html, text, url, pdf_base64" },
  );
export type SubmitRequest = z.infer<typeof SubmitRequest>;

export const SubmitResponse = z.object({
  id: z.string(),
  doc_id: z.string(),
  status: ItemStatus,
  status_url: z.string(),
  /** True when this request matched an earlier one (same Idempotency-Key or dedupe key). */
  duplicate: z.boolean(),
});
export type SubmitResponse = z.infer<typeof SubmitResponse>;

export const ItemEvent = z.object({
  at: z.string(),
  type: z.string(),
  detail: z.string().optional(),
});
export type ItemEvent = z.infer<typeof ItemEvent>;

/** Public view of an item (`GET /v1/items/:id`). */
export const ItemView = z.object({
  id: z.string(),
  doc_id: z.string(),
  title: z.string(),
  kind: Kind,
  profile: Profile,
  status: ItemStatus,
  revision: z.number().int().positive(),
  thread_key: z.string().nullable(),
  source: z.string(),
  source_label: z.string().nullable(),
  pages: z.number().int().nullable(),
  device_filename: z.string().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  review_id: z.string().nullable(),
  events: z.array(ItemEvent).optional(),
  deliveries: z
    .array(z.object({ sink: z.string(), state: z.string(), attempts: z.number(), error: z.string().nullable() }))
    .optional(),
});
export type ItemView = z.infer<typeof ItemView>;
