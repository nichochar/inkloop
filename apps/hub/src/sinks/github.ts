import type { Hub } from "../context.ts";
import type { ItemRow } from "../db.ts";
import { errorMessage } from "../errors.ts";
import type { SinkResult } from "./types.ts";

/** Shared by the GitHub sinks: one request helper, one error classifier. */

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
export const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export class GithubError extends Error {
  constructor(readonly result: SinkResult) {
    super(result.error);
  }
}

/** Call the REST API. Throws GithubError carrying a classified SinkResult on any failure. */
export async function github(hub: Hub, method: string, path: string, body?: unknown): Promise<Response> {
  const token = hub.env.GITHUB_TOKEN;
  if (!token) throw new GithubError({ ok: false, retryable: false, error: "GITHUB_TOKEN is not configured" });
  let res: Response;
  try {
    res = await hub.deps.fetch(API + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "inkloop-hub",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new GithubError({ ok: false, retryable: true, error: `GitHub request failed: ${errorMessage(e)}` });
  }
  if (res.ok) return res;
  throw new GithubError(await classify(hub, res, `${method} ${path.split("?")[0]}`));
}

/**
 * Rate limits (429, or 403 with no remaining quota) and 5xx are retryable,
 * honouring Retry-After / X-RateLimit-Reset. 401, 403, 404, 422 and other 4xx
 * are permanent: retrying cannot fix a bad token, a missing repo or a locked PR.
 */
async function classify(hub: Hub, res: Response, what: string): Promise<SinkResult> {
  let message = "";
  try {
    message = ((await res.json()) as { message?: string }).message ?? "";
  } catch {
    // Not JSON.
  }
  const error = `GitHub ${what} answered HTTP ${res.status}${message ? `: ${message.slice(0, 200)}` : ""}`;
  const limited = res.status === 429 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(message)));
  if (limited || res.status >= 500) {
    const after = Number(res.headers.get("retry-after"));
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const wait = after > 0 ? after : reset > 0 ? Math.max(1, Math.ceil(reset - hub.now() / 1000)) : undefined;
    return { ok: false, retryable: true, error, ...(wait ? { retryAfterSeconds: wait } : {}) };
  }
  return { ok: false, retryable: false, error };
}

/** `{repo, pr}` from the item's context: top level or under `github`. */
export function prTarget(context: unknown): { repo: string; pr: number } | null {
  const c = (context ?? {}) as Record<string, unknown>;
  for (const src of [c, (c.github ?? {}) as Record<string, unknown>]) {
    const repo = src.repo;
    const pr = typeof src.pr === "string" ? Number(src.pr) : src.pr;
    if (typeof repo === "string" && REPO_RE.test(repo) && typeof pr === "number" && Number.isInteger(pr) && pr > 0) return { repo, pr };
  }
  return null;
}

export function contextRepo(context: unknown): string | null {
  const c = (context ?? {}) as Record<string, unknown>;
  const repo = c.repo ?? (c.github as Record<string, unknown> | undefined)?.repo;
  return typeof repo === "string" && REPO_RE.test(repo) ? repo : null;
}

/** The opaque context the submitter attached (repo, PR, session...), or null. */
export function itemContext(item: ItemRow): unknown {
  return item.context ? (JSON.parse(item.context) as unknown) : null;
}

/** `owner/name` or `owner/*`, compared case-insensitively as GitHub does. */
export const REPO_PATTERN_RE = /^[A-Za-z0-9_.-]{1,100}\/([A-Za-z0-9_.-]{1,100}|\*)$/;

export function repoAllowed(repo: string, allowed: readonly string[]): boolean {
  const r = repo.toLowerCase();
  const owner = r.split("/")[0];
  return allowed.some((p) => {
    const q = p.toLowerCase();
    return q === r || q === `${owner}/*`;
  });
}

/** Shared by both GitHub sinks: unusable without a token or an allowlist. */
export function githubProblem(target: { allowed_repos: string[] }, env: { GITHUB_TOKEN?: string }): string | null {
  if (!env.GITHUB_TOKEN) return "GITHUB_TOKEN is not configured";
  if (target.allowed_repos.length === 0) return "allowed_repos is empty: list the repos (owner/name or owner/*) this sink may write to";
  return null;
}

export function notAllowed(repo: string): SinkResult {
  return { ok: false, retryable: false, error: `repository ${repo} is not in this sink's allowed_repos` };
}
