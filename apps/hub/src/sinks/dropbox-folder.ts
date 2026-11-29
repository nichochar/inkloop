import { z } from "zod";
import { sanitizeTitle } from "@inkloop/core";
import { DropboxError } from "../device/dropbox-client.ts";
import { dropboxClient } from "../device/dropbox.ts";
import { dropboxConfigured } from "../env.ts";
import { errorMessage } from "../errors.ts";
import { isOutboxFolder, joinPath, OUTBOX_DIR, PathNotAllowed } from "../lib/allowlist.ts";
import { defineSink, type SinkResult } from "./types.ts";

const Options = z.object({
  type: z.literal("dropbox_folder"),
  folder: z.string().default(OUTBOX_DIR).refine(isOutboxFolder, { message: `folder must be ${OUTBOX_DIR} or inside it` }),
});

/** Required files first; the PDF and notes are skipped when the review has none. */
const FILES = [
  { name: "review.json", required: true },
  { name: "summary.md", required: true },
  { name: "notes.md", required: false },
  { name: "annotated.pdf", required: false },
] as const;

/**
 * `<folder>/<Title> [<docid>]/` with the review files. The outbox is the hub's
 * own tree, so files are overwritten: a retry rewrites the same bytes.
 */
export const dropboxFolderSink = defineSink({
  type: "dropbox_folder",
  options: Options,
  async deliver(ctx, _review, item, target): Promise<SinkResult> {
    if (!dropboxConfigured(ctx.hub.env)) return { ok: false, retryable: false, error: "Dropbox is not configured" };
    const dir = joinPath(target.folder, `${sanitizeTitle(item.title)} [${item.doc_id}]`);
    const c = dropboxClient(ctx.hub);
    const written: string[] = [];
    try {
      for (const f of FILES) {
        const bytes = await ctx.readReviewFile(f.name);
        if (!bytes) {
          if (f.required) return { ok: false, retryable: false, error: `${f.name} is missing from the review` };
          continue;
        }
        await c.upload(joinPath(dir, f.name), bytes, { overwrite: true });
        written.push(f.name);
      }
    } catch (e) {
      if (e instanceof PathNotAllowed) return { ok: false, retryable: false, error: e.message };
      if (e instanceof DropboxError) return { ok: false, retryable: e.status === 429 || e.status >= 500, error: e.message };
      return { ok: false, retryable: true, error: `Dropbox upload failed: ${errorMessage(e)}` };
    }
    return { ok: true, receipt: { folder: dir, files: written } };
  },
});
