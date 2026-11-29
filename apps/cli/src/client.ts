import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CliError, HubError } from "./errors.ts";

export const USER_AGENT = "inkloop-cli/0.1";

export interface RequestOptions {
  json?: unknown;
  body?: FormData;
  headers?: Record<string, string>;
  query?: Record<string, string | undefined>;
  /** Defaults to 30 s; uploads pass more. */
  timeoutMs?: number;
  /** False for `/healthz`, which is public. */
  auth?: boolean;
}

export class HubClient {
  readonly baseUrl: string;
  readonly #token: string | undefined;
  readonly #fetch: typeof fetch;

  constructor(baseUrl: string, token: string | undefined, fetchImpl: typeof fetch) {
    this.baseUrl = baseUrl;
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  url(path: string, query?: Record<string, string | undefined>): string {
    const u = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, v);
    return u.toString();
  }

  /** Returns the response only when it is 2xx; everything else becomes a HubError. */
  async request(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { "user-agent": USER_AGENT, ...opts.headers };
    if (opts.auth !== false && this.#token) headers.authorization = `Bearer ${this.#token}`;
    let body: string | FormData | undefined;
    if (opts.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.json);
    } else if (opts.body) {
      body = opts.body;
    }
    const res = await this.#send(this.url(path, opts.query), { method, headers, body }, opts.timeoutMs ?? 30_000);
    if (!res.ok) throw await toHubError(res);
    return res;
  }

  async json<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.request(method, path, opts);
    try {
      return (await res.json()) as T;
    } catch {
      throw new CliError(`${method} ${path}: hub sent a response that is not JSON`);
    }
  }

  /**
   * Saves a file link to disk. The bearer token goes only to the hub's own
   * origin and only for unsigned links: a signed link needs nothing else, and
   * a link elsewhere must never see the token.
   */
  async download(link: string, dest: string): Promise<void> {
    const u = new URL(link);
    const headers: Record<string, string> = { "user-agent": USER_AGENT };
    if (u.origin === new URL(this.baseUrl).origin && !u.searchParams.has("sig") && this.#token) {
      headers.authorization = `Bearer ${this.#token}`;
    }
    const res = await this.#send(link, { headers }, 120_000);
    if (!res.ok) throw await toHubError(res);
    if (!res.body) throw new CliError(`empty response for ${u.pathname}`);
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(dest));
  }

  async #send(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    try {
      return await this.#fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      if (err.name === "TimeoutError") throw new CliError(`${new URL(url).origin} did not answer within ${timeoutMs / 1000} s`);
      const why = err.cause?.code ?? err.cause?.message ?? err.message;
      throw new CliError(`cannot reach ${new URL(url).origin}: ${why}`);
    }
  }
}

/**
 * A 429 is reported once with the wait, never retried here: an agent that loops
 * on it would only extend the window, and a person can rerun the command.
 */
async function toHubError(res: Response): Promise<HubError> {
  const err = await parseError(res);
  if (res.status !== 429) return err;
  const fromBody = typeof err.details.retry_after === "number" ? err.details.retry_after : undefined;
  const fromHeader = Number(res.headers.get("retry-after"));
  const wait = fromBody ?? (Number.isFinite(fromHeader) && fromHeader > 0 ? fromHeader : undefined);
  const base = err.code === "http_error" ? "rate limited by the hub" : err.message;
  return new HubError(429, err.code, `${base}; try again in ${wait !== undefined ? `${wait} s` : "a minute"}`, err.details);
}

async function parseError(res: Response): Promise<HubError> {
  const raw = await res.text().catch(() => "");
  try {
    const body = JSON.parse(raw) as { error?: { code?: unknown; message?: unknown } & Record<string, unknown> };
    if (body.error && typeof body.error.message === "string") {
      const { code, message, ...details } = body.error;
      return new HubError(res.status, typeof code === "string" ? code : "error", message, details);
    }
  } catch {
    // Not our JSON error shape: a proxy, a crash page, or a hub without this route.
  }
  const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 160);
  return new HubError(res.status, "http_error", `HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`);
}
