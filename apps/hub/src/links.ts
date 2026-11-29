import { keys } from "@inkloop/core";
import type { Hub } from "./context.ts";
import { filePath, signFileUrl } from "./lib/signed.ts";

export interface ReviewLinks {
  /** Needs a bearer token. */
  status_url: string;
  /** Needs a bearer token. */
  review_url: string;
  /** Needs a bearer token. */
  summary_url: string;
  /** Signed (no token needed) when FILE_SIGNING_KEY is set; expires. */
  annotated_pdf_url: string;
  notes_url: string;
  expires_at: string | null;
}

/** An item file URL: signed and expiring when a signing key exists, otherwise bearer-only. */
export async function fileUrl(hub: Hub, itemId: string, path: string, ttlS?: number): Promise<string> {
  const key = hub.env.FILE_SIGNING_KEY;
  if (!key) return hub.config.public_base_url + filePath(itemId, path);
  return signFileUrl(key, hub.config.public_base_url, itemId, path, hub.now(), ttlS);
}

/** Path of a review file relative to the item folder, as served under `/files/`. */
export function reviewFilePath(itemId: string, reviewId: string, name: string): string {
  return keys.reviewPrefix(itemId, reviewId).slice(keys.itemPrefix(itemId).length) + name;
}

export async function reviewLinks(hub: Hub, itemId: string, reviewId: string, ttlS: number): Promise<ReviewLinks> {
  const base = hub.config.public_base_url;
  return {
    status_url: `${base}/v1/items/${itemId}`,
    review_url: `${base}/v1/items/${itemId}/review`,
    summary_url: `${base}/v1/items/${itemId}/review?format=md`,
    annotated_pdf_url: await fileUrl(hub, itemId, reviewFilePath(itemId, reviewId, "annotated.pdf"), ttlS),
    notes_url: await fileUrl(hub, itemId, reviewFilePath(itemId, reviewId, "notes.md"), ttlS),
    expires_at: hub.env.FILE_SIGNING_KEY ? new Date(hub.now() + ttlS * 1000).toISOString() : null,
  };
}
