import { z } from "zod";
import { contextRepo, github, GithubError, githubProblem, itemContext, notAllowed, REPO_PATTERN_RE, REPO_RE, repoAllowed } from "./github.ts";
import { defineSink, type SinkResult } from "./types.ts";

const Options = z.object({
  type: z.literal("github_dispatch"),
  /** owner/name; absent: the item's `context.repo`. */
  repo: z.string().regex(REPO_RE, "repo must be owner/name").optional(),
  event_type: z.string().min(1).max(100).default("inkloop_review"),
  /** Repos this sink may dispatch to (`owner/name` or `owner/*`). Empty: the sink is unusable. */
  allowed_repos: z.array(z.string().regex(REPO_PATTERN_RE, "use owner/name or owner/*")).default([]),
});

/**
 * `repository_dispatch` with the item id, so a workflow can pull the review.
 * GitHub has no idempotency key here: a retry after a lost response can
 * dispatch twice, so receivers should dedupe on `review_id`.
 */
export const githubDispatchSink = defineSink({
  type: "github_dispatch",
  options: Options,
  problem: (target, env) => githubProblem(target, env),
  async deliver(ctx, review, item, target): Promise<SinkResult> {
    const repo = target.repo ?? contextRepo(itemContext(item));
    if (!repo) return { ok: false, retryable: false, error: "no repository: set repo on the sink or context.repo on the item" };
    if (!repoAllowed(repo, target.allowed_repos)) return notAllowed(repo);
    try {
      await github(ctx.hub, "POST", `/repos/${repo}/dispatches`, {
        event_type: target.event_type,
        client_payload: {
          item_id: item.id,
          review_id: review.review_id,
          doc_id: item.doc_id,
          title: item.title,
          status_url: ctx.links.status_url,
          context: itemContext(item),
        },
      });
      return { ok: true, receipt: { repo, event_type: target.event_type } };
    } catch (e) {
      if (e instanceof GithubError) return e.result;
      throw e;
    }
  },
});
