import type { Review } from "@inkloop/core";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HubClient } from "../client.ts";
import { bool, itemId, str, type Command } from "../command.ts";
import { CliError, EXIT, HubError } from "../errors.ts";
import { json } from "../format.ts";

interface ReviewResponse extends Review {
  links: {
    annotated_pdf_url: string;
    notes_url: string;
    crops: Record<string, string>;
  } & Record<string, unknown>;
}

/** Crop names come from the hub; anything that could escape the folder is refused. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

/** No review yet is the normal case for hours; the message tells agents to stop rather than retry. */
async function fetchOrNotReady<T>(id: string, get: () => Promise<T>): Promise<T> {
  try {
    return await get();
  } catch (e) {
    if (e instanceof HubError && e.code === "no_review") {
      const st = typeof e.details.status === "string" ? ` (status: ${e.details.status})` : "";
      throw new CliError(
        `No review yet for ${id}${st}. Pen reviews take hours: do not wait or poll; check again later with inkloop review ${id}.`,
        EXIT.notReady,
      );
    }
    throw e;
  }
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
    }),
  );
}

export async function downloadReview(hub: HubClient, id: string, dir: string): Promise<{ files: string[]; review: Review }> {
  const res = await fetchOrNotReady(id, () => hub.json<ReviewResponse>("GET", `/v1/items/${id}/review`));
  const { links, ...review } = res;
  const summary = await (await hub.request("GET", `/v1/items/${id}/review`, { query: { format: "md" } })).text();

  await mkdir(join(dir, "crops"), { recursive: true });
  await writeFile(join(dir, "review.json"), json(review));
  await writeFile(join(dir, "summary.md"), summary);
  const files = ["review.json", "summary.md"];

  const jobs: { link: string; name: string }[] = [{ link: links.annotated_pdf_url, name: "annotated.pdf" }];
  if (review.artifacts.notes) jobs.push({ link: links.notes_url, name: "notes.md" });
  for (const crop of review.artifacts.crops) {
    const link = links.crops[crop];
    if (!SAFE_NAME.test(crop)) throw new CliError(`refusing to save a crop named ${JSON.stringify(crop)}`);
    if (!link) throw new CliError(`the hub sent no link for crop ${crop}`);
    jobs.push({ link, name: `crops/${crop}` });
  }
  await pool(jobs, 6, async (j) => {
    await hub.download(j.link, join(dir, j.name));
    files.push(j.name);
  });
  return { files, review };
}

export const review: Command = {
  name: "review",
  summary: "Print or download an item's review",
  positionals: 1,
  options: { json: { type: "boolean" }, download: { type: "string", short: "d" } },
  help: `Usage: inkloop review <item-id> [--json] [--download <dir>]

Prints the review summary (markdown, ready to paste to an agent).
  --json             Print review.json instead
  --download <dir>   Save review.json, summary.md, notes.md (read profile),
                     annotated.pdf and crops/*.png into <dir>. Prints the path of
                     summary.md (read it first) and a count of what is in the review

Exit code 3 means there is no review yet. Reviews take hours: come back later, do not poll.`,
  async run({ values, positionals }, ctx) {
    const id = itemId(positionals[0]!);
    const hub = await ctx.hub();
    const dirArg = str(values, "download");
    if (dirArg !== undefined) {
      const dir = resolve(ctx.io.cwd, dirArg);
      const { files, review } = await downloadReview(hub, id, dir);
      const summaryPath = join(dir, "summary.md");
      const crops = files.filter((f) => f.startsWith("crops/")).length;
      const counts = {
        annotations: review.annotations.length,
        fields: review.fields.length,
        unclassified: review.unclassified.length,
        crops,
      };
      if (bool(values, "json")) {
        return ctx.io.stdout(json({ dir, summary: summaryPath, review_id: review.review_id, counts, files: files.sort() }));
      }
      const n = (k: keyof typeof counts, word: string) => `${counts[k]} ${word}${counts[k] === 1 ? "" : "s"}`;
      ctx.io.stdout(
        `${summaryPath}\n` +
          `${review.review_id}: ${n("annotations", "annotation")}, ${n("fields", "field")}, ${n("unclassified", "unclassified mark")}, ${n("crops", "crop")} in ${join(dir, "crops")}\n`,
      );
      return;
    }
    if (bool(values, "json")) {
      const { links: _links, ...rev } = await fetchOrNotReady(id, () => hub.json<ReviewResponse>("GET", `/v1/items/${id}/review`));
      return ctx.io.stdout(json(rev));
    }
    const md = await fetchOrNotReady(id, async () => (await hub.request("GET", `/v1/items/${id}/review`, { query: { format: "md" } })).text());
    ctx.io.stdout(md.endsWith("\n") ? md : md + "\n");
  },
};
