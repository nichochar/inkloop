/**
 * A deterministic hub for tests: real local D1 and R2, the real handlers, an
 * in-memory queue drained one message at a time through the real `queue()`
 * handler (via `createMessageBatch` / `getQueueResult`), fake press, fake
 * Dropbox, a recording webhook endpoint and a manual clock.
 */
import { createExecutionContext, createMessageBatch, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { env as baseEnv } from "cloudflare:workers";
import type { BuildReview, InterpretInput } from "@inkloop/core";
import type { Env } from "../../src/env.ts";
import { generateToken, hashToken, hex, hmacSha256 } from "../../src/lib/crypto.ts";
import { QUEUE_MAX_RETRIES, type Job } from "../../src/pipeline/jobs.ts";
import { makeHub, type Hub } from "../../src/context.ts";
import { createWorker } from "../../src/worker.ts";
import { FAKE_APP_KEY, FAKE_REFRESH_TOKEN, FakeDropbox } from "./fake-dropbox.ts";
import { FakePress, fakeBuildReview } from "./fakes.ts";

export const ADMIN = "test-admin-token-0123456789";
export const SIGNING_KEY = "test-file-signing-key";
export const WEBHOOK_SECRET = "whsec_" + btoa("test-webhook-secret-bytes");
export const BASE = "https://hub.test";
export const DROPBOX_APP_SECRET = "test-dropbox-app-secret";

interface QueuedMessage {
  id: string;
  body: Job;
  attempts: number;
  /** A retried message runs no earlier than this (fake clock, ms). */
  notBefore?: number;
}

export class TestQueue implements Queue<Job> {
  pending: QueuedMessage[] = [];
  dlq: QueuedMessage[] = [];
  sent: Job[] = [];
  retries: { type: string; attempts: number; delaySeconds?: number }[] = [];
  private n = 0;

  async metrics(): Promise<QueueMetrics> {
    return { backlogCount: this.pending.length, backlogBytes: 0 };
  }
  async send(body: Job): Promise<QueueSendResponse> {
    this.sent.push(body);
    this.pending.push({ id: `m${++this.n}`, body, attempts: 1 });
    return { metadata: { metrics: { backlogCount: this.pending.length, backlogBytes: 0 } } };
  }
  async sendBatch(messages: Iterable<MessageSendRequest<Job>>): Promise<QueueSendBatchResponse> {
    for (const m of messages) await this.send(m.body);
    return { metadata: { metrics: { backlogCount: this.pending.length, backlogBytes: 0 } } };
  }
  types(): string[] {
    return this.pending.map((m) => m.body.type);
  }
}

export interface WebhookCall {
  url: string;
  headers: Headers;
  body: string;
}

export interface HttpCall {
  method: string;
  url: string;
  headers: Headers;
  body: string;
}

export type Handler = (req: Request, body: string) => Response | Promise<Response>;

export interface World {
  env: Env;
  queue: TestQueue;
  press: FakePress;
  dbx: FakeDropbox;
  clock: { t: number };
  webhooks: WebhookCall[];
  /** HTTP statuses the webhook endpoint answers with, in order (then 200). */
  webhookStatuses: number[];
  interpretInputs: InterpretInput[];
  /** Fake HTTP by hostname (pages, GitHub, Notion). Every call is recorded in `http`. */
  hosts: Map<string, Handler>;
  http: HttpCall[];
  worker: ExportedHandler<Env>;
  /** POST a correctly signed Dropbox webhook. */
  hook(): Promise<Response>;
  /** The handler context the worker builds, for calling pipeline steps directly. */
  hub(): Hub;
  fetch(path: string, init?: RequestInit & { token?: string | null }): Promise<Response>;
  /** Deliver queued messages until none are left (or `max` deliveries). Returns the job types handled. */
  drain(max?: number): Promise<string[]>;
  cron(): Promise<void>;
  mint(scopes: string, name?: string): Promise<{ token: string; id: string }>;
}

let worldSeq = 0;

export interface WorldOptions {
  config?: Record<string, unknown>;
  env?: Partial<Env>;
  dropbox?: boolean;
  /** "real": use the PRESS service binding (the e2e project binds the real press Worker). */
  press?: "fake" | "real";
  /** Replaces the fake review builder (e2e passes the real one with fake model providers). */
  buildReview?: BuildReview;
}

export function makeWorld(opts: WorldOptions = {}): World {
  const base = baseEnv as unknown as Env;
  const queue = new TestQueue();
  const press = new FakePress(base.ARTIFACTS);
  const dbx = new FakeDropbox();
  const clock = { t: Date.UTC(2030, 0, 1, 12) + ++worldSeq * 86_400_000 };
  const webhooks: WebhookCall[] = [];
  const webhookStatuses: number[] = [];
  const interpretInputs: InterpretInput[] = [];
  const hosts = new Map<string, Handler>();
  const http: HttpCall[] = [];

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const host = new URL(req.url).hostname;
    if (host.endsWith("dropboxapi.com")) return dbx.fetch(req);
    if (host === "hooks.test") {
      webhooks.push({ url: req.url, headers: req.headers, body: await req.text() });
      return new Response("ok", { status: webhookStatuses.shift() ?? 200 });
    }
    const handler = hosts.get(host);
    if (!handler) throw new Error(`unexpected outbound fetch to ${host}`);
    const isForm = (req.headers.get("content-type") ?? "").startsWith("multipart/");
    const body = isForm ? "<multipart>" : new TextDecoder().decode(await req.clone().arrayBuffer());
    http.push({ method: req.method, url: req.url, headers: req.headers, body });
    return handler(req, body);
  }) as typeof fetch;

  const env: Env = {
    ...base,
    JOBS: queue,
    PRESS: opts.press === "real" ? base.PRESS : press,
    INKLOOP_CONFIG: JSON.stringify({
      public_base_url: BASE,
      sinks: { hook: { type: "webhook", url: "https://hooks.test/inkloop" } },
      ...opts.config,
    }),
    INKLOOP_ADMIN_TOKEN: ADMIN,
    FILE_SIGNING_KEY: SIGNING_KEY,
    WEBHOOK_SECRET,
    DROPBOX_APP_SECRET,
    ...(opts.dropbox === false ? {} : { DROPBOX_APP_KEY: FAKE_APP_KEY, DROPBOX_REFRESH_TOKEN: FAKE_REFRESH_TOKEN }),
    ...opts.env,
  };
  const buildReview = opts.buildReview ?? fakeBuildReview(interpretInputs);
  const deps = { buildReview, fetch: fakeFetch, now: () => clock.t };
  const worker = createWorker(() => deps);

  const world: World = {
    env,
    queue,
    press,
    dbx,
    clock,
    webhooks,
    webhookStatuses,
    interpretInputs,
    hosts,
    http,
    worker,
    hub: () => makeHub(env, deps),
    async hook() {
      const body = JSON.stringify({ list_folder: { accounts: ["dbid:test"] } });
      const sig = hex(await hmacSha256(DROPBOX_APP_SECRET, body));
      return world.fetch("/v1/hooks/dropbox", { method: "POST", token: null, body, headers: { "x-dropbox-signature": sig } });
    },
    async fetch(path, init = {}) {
      const { token = ADMIN, ...rest } = init;
      const headers = new Headers(rest.headers);
      if (token) headers.set("authorization", `Bearer ${token}`);
      const ctx = createExecutionContext();
      const res = await worker.fetch!(new Request(BASE + path, { ...rest, headers }) as never, env, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    },
    async drain(max = 200) {
      const handled: string[] = [];
      for (let i = 0; i < max && queue.pending.length; i++) {
        const msg = queue.pending.shift()!;
        // Time passes while a retried message waits out its delay.
        if (msg.notBefore && msg.notBefore > clock.t) clock.t = msg.notBefore;
        const batch = createMessageBatch<Job>("inkloop-jobs", [{ id: msg.id, timestamp: clock.t, attempts: msg.attempts, body: msg.body }]);
        // getQueueResult does not report retry delays; record them on the way through.
        let delaySeconds: number | undefined;
        const m = batch.messages[0]!;
        const retry = m.retry.bind(m);
        Object.defineProperty(m, "retry", {
          value: (o?: QueueRetryOptions) => {
            delaySeconds = o?.delaySeconds;
            retry(o);
          },
        });
        const ctx = createExecutionContext();
        await worker.queue!(batch as never, env, ctx);
        const result = await getQueueResult(batch, ctx);
        handled.push(msg.body.type);
        if (!result.retryBatch.retry && !result.retryMessages.some((r) => r.msgId === msg.id)) continue;
        queue.retries.push({ type: msg.body.type, attempts: msg.attempts, ...(delaySeconds !== undefined ? { delaySeconds } : {}) });
        // Platform semantics: after max_retries redeliveries the message goes to the DLQ.
        if (msg.attempts > QUEUE_MAX_RETRIES) queue.dlq.push(msg);
        else queue.pending.push({ ...msg, attempts: msg.attempts + 1, notBefore: clock.t + (delaySeconds ?? 0) * 1000 });
      }
      return handled;
    },
    async cron() {
      const ctx = createExecutionContext();
      await worker.scheduled!({ scheduledTime: clock.t, cron: "*/5 * * * *", noRetry() {} } as ScheduledController, env, ctx);
      await waitOnExecutionContext(ctx);
    },
    async mint(scopes, name = "test") {
      const token = generateToken();
      const id = `tok_${Math.random().toString(16).slice(2, 14)}`;
      await env.DB.prepare(`INSERT INTO tokens (id, name, token_hash, scopes, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`)
        .bind(id, name, await hashToken(token), scopes, clock.t)
        .run();
      return { token, id };
    },
  };
  return world;
}

/** Submit markdown as the given token and return the item id. */
export async function submitMd(w: World, body: Record<string, unknown> = {}, token: string = ADMIN): Promise<{ id: string; doc_id: string }> {
  const res = await w.fetch("/v1/items", {
    method: "POST",
    token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Cache plan", markdown: "# Cache plan\n\nBody.\n", ...body }),
  });
  if (res.status !== 202) throw new Error(`submit failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { id: string; doc_id: string };
}

export async function item(w: World, id: string): Promise<Record<string, any>> {
  return (await (await w.fetch(`/v1/items/${id}`)).json()) as Record<string, any>;
}
