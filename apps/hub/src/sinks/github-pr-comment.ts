import { z } from "zod";
import { renderPrComment } from "@inkloop/interpret";
import { keys, LayoutMap } from "@inkloop/core";
import { fileUrl, reviewFilePath } from "../links.ts";
import { MAX_LINK_TTL_S } from "../lib/signed.ts";
import { github, GithubError, githubProblem, itemContext, notAllowed, prTarget, REPO_PATTERN_RE, repoAllowed } from "./github.ts";
import { defineSink, type SinkResult } from "./types.ts";

const Options = z.object({
  type: z.literal("github_pr_comment"),
  /** Link crops as signed images (7-day links). GitHub proxies and caches them. */
  image_links: z.boolean().default(true),
  /** Repos this sink may comment on (`owner/name` or `owner/*`). Empty: the sink is unusable. */
  allowed_repos: z.array(z.string().regex(REPO_PATTERN_RE, "use owner/name or owner/*")).default([]),
});

const MAX_BODY = 65_000;
const MAX_PAGES = 30;

export const marker = (reviewId: string) => `<!-- inkloop:${reviewId} -->`;

/**
 * One comment per review on `context.repo` / `context.pr`. The hidden marker
 * makes retries idempotent: an existing comment with it is updated, not duplicated.
 */
export const githubPrCommentSink = defineSink({
  type: "github_pr_comment",
  options: Options,
  problem: (target, env) => githubProblem(target, env),
  async deliver(ctx, review, item, target): Promise<SinkResult> {
    const { hub } = ctx;
    const where = prTarget(itemContext(item));
    if (!where) return { ok: false, retryable: false, error: "item context has no GitHub target: set context.repo (owner/name) and context.pr" };
    // Any submit token chooses context.repo: the hub's GitHub token goes only where the owner allowed.
    if (!repoAllowed(where.repo, target.allowed_repos)) return notAllowed(where.repo);

    const crops = new Map<string, string>();
    if (target.image_links && hub.env.FILE_SIGNING_KEY) {
      const names = new Set([
        ...review.artifacts.crops,
        ...review.annotations.map((a) => a.crop),
        ...review.unclassified.map((u) => u.crop),
        ...review.fields.flatMap((f) => (f.crop ? [f.crop] : [])),
      ]);
      for (const name of names) crops.set(name, await fileUrl(hub, item.id, reviewFilePath(item.id, review.review_id, `crops/${name}`), MAX_LINK_TTL_S));
    }
    const layoutObj = await hub.env.ARTIFACTS.get(keys.layout(item.id));
    const layout = layoutObj ? LayoutMap.safeParse(await layoutObj.json()) : null;
    let body = `${marker(review.review_id)}\n${renderPrComment(review, {
      ...(crops.size ? { cropUrl: (name: string) => crops.get(name) ?? name } : {}),
      ...(layout?.success ? { layout: layout.data } : {}),
    })}`;
    if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n_(truncated; the full review is at ${ctx.links.review_url})_\n`;

    try {
      const existing = await findComment(ctx.hub, where.repo, where.pr, marker(review.review_id));
      const res = existing
        ? await github(hub, "PATCH", `/repos/${where.repo}/issues/comments/${existing}`, { body })
        : await github(hub, "POST", `/repos/${where.repo}/issues/${where.pr}/comments`, { body });
      const c = (await res.json()) as { id: number; html_url: string };
      return { ok: true, receipt: { comment_id: c.id, url: c.html_url, updated: !!existing } };
    } catch (e) {
      if (e instanceof GithubError) return e.result;
      throw e;
    }
  },
});

async function findComment(hub: Parameters<typeof github>[0], repo: string, pr: number, mark: string): Promise<number | null> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await github(hub, "GET", `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    const list = (await res.json()) as { id: number; body?: string }[];
    const hit = list.find((c) => c.body?.includes(mark));
    if (hit) return hit.id;
    if (list.length < 100 || !/rel="next"/.test(res.headers.get("link") ?? "")) return null;
  }
  return null;
}
