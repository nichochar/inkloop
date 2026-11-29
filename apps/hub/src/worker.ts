import { handleFetch } from "./api/index.ts";
import { makeHub, type Deps } from "./context.ts";
import type { Env } from "./env.ts";
import { errorMessage } from "./errors.ts";
import { handleBatch } from "./pipeline/consumer.ts";
import { runCron } from "./pipeline/cron.ts";
import type { Job } from "./pipeline/jobs.ts";
import { SOURCES } from "./sources/index.ts";

const CONFIG_RETRY_S = 300;

/**
 * The Worker's handlers, built around injected dependencies so tests can run
 * the real code with a fake `buildReview`, fake outbound HTTP and a fake clock.
 */
export function createWorker(deps: () => Deps): ExportedHandler<Env> {
  return {
    fetch(req, env, ctx) {
      return handleFetch(req as unknown as Request, env, deps(), ctx);
    },

    async queue(batch, env) {
      let hub;
      try {
        hub = makeHub(env, deps());
      } catch (e) {
        // A bad config is an operator problem, not the messages' fault. Re-send
        // them as fresh messages (attempts start over) in 5 minutes instead of
        // retrying, which would walk them into the DLQ. /healthz shows the error.
        console.error(JSON.stringify({ msg: "queue: config invalid; deferring batch", error: errorMessage(e) }));
        try {
          const bodies = batch.messages.map((m) => ({ body: m.body as Job, contentType: "json" as const }));
          for (let i = 0; i < bodies.length; i += 100) await env.JOBS.sendBatch(bodies.slice(i, i + 100), { delaySeconds: CONFIG_RETRY_S });
          batch.ackAll();
        } catch {
          batch.retryAll({ delaySeconds: CONFIG_RETRY_S });
        }
        return;
      }
      await handleBatch(hub, batch);
    },

    async scheduled(_controller, env) {
      await runCron(makeHub(env, deps()));
    },

    async email(message, env) {
      const hub = makeHub(env, deps());
      for (const source of SOURCES) {
        if (source.email && (await source.email(message, hub))) return;
      }
      message.setReject("this address does not accept mail");
    },
  };
}
