import type { Hub } from "../context.ts";
import { clip, eventStmt, failItem, kvSet } from "../db.ts";
import { errorMessage, isPermanent, RetryLater } from "../errors.ts";
import { deliver } from "./deliver.ts";
import { interpret } from "./interpret.ts";
import { backoffSeconds, Job, MAX_ATTEMPTS } from "./jobs.ts";
import { observeInk } from "./observe.ts";
import { pollDevice } from "./poll.ts";
import { render } from "./render.ts";
import { sourceNamed } from "../sources/index.ts";
import { deliverToSink, failDelivery, releaseDelivery } from "./sink.ts";

/** A service asking for a longer wait than this is retried after this anyway. */
const MAX_RETRY_AFTER_S = 3600;

export const POLL_STATUS_KEY = "device.poll.status";
export const sourceStatusKey = (name: string) => `source.${name}.status`;

async function run(hub: Hub, job: Job): Promise<void> {
  switch (job.type) {
    case "render":
      return render(hub, job.itemId);
    case "deliver":
      return deliver(hub, job.itemId);
    case "device.poll":
      await pollDevice(hub);
      return kvSet(hub, POLL_STATUS_KEY, JSON.stringify({ at: hub.now(), ok: true }));
    case "ink.observed":
      return observeInk(hub, job.itemId, job.sha256);
    case "interpret":
      return interpret(hub, job.itemId, job.reviewId);
    case "sink":
      return deliverToSink(hub, job.deliveryId);
    case "source.poll": {
      const source = sourceNamed(job.source);
      if (!source?.poll) return;
      await source.poll(hub);
      return kvSet(hub, sourceStatusKey(job.source), JSON.stringify({ at: hub.now(), ok: true }));
    }
  }
}

/**
 * Record a failed attempt that will be retried. Bumping `updated_at` keeps the
 * cron from re-enqueueing work that is merely waiting out its backoff.
 */
async function onRetry(hub: Hub, job: Job, error: string, attempt: number, delaySeconds: number): Promise<void> {
  const db = hub.env.DB;
  const detail = `attempt ${attempt}/${MAX_ATTEMPTS}: ${error}`;
  const now = hub.now();
  switch (job.type) {
    case "render":
    case "deliver":
    case "interpret":
      await db.batch([
        db.prepare(`UPDATE items SET attempts = ?1, error = ?2, updated_at = ?3 WHERE id = ?4`).bind(attempt, clip(error), now, job.itemId),
        // The retry message must be able to take the review again.
        ...(job.type === "interpret"
          ? [db.prepare(`UPDATE reviews SET lease_until = NULL, updated_at = ?1 WHERE id = ?2`).bind(now, job.reviewId)]
          : []),
        eventStmt(hub, job.itemId, `${job.type}.retry`, detail),
      ]);
      return;
    case "ink.observed":
      await db.batch([
        db.prepare(`UPDATE ink SET touched_at = ?1 WHERE item_id = ?2 AND sha256 = ?3`).bind(now, job.itemId, job.sha256),
        eventStmt(hub, job.itemId, "ink.retry", detail),
      ]);
      return;
    case "sink":
      await releaseDelivery(hub, job.deliveryId, error, delaySeconds);
      return;
    case "device.poll":
      await kvSet(hub, POLL_STATUS_KEY, JSON.stringify({ at: now, ok: false, error: clip(error, 300) }));
      return;
    case "source.poll":
      await kvSet(hub, sourceStatusKey(job.source), JSON.stringify({ at: now, ok: false, error: clip(error, 300) }));
      return;
  }
}

/** The row this job was moving forward is marked failed with the error. */
async function onGiveUp(hub: Hub, job: Job, error: string): Promise<void> {
  const db = hub.env.DB;
  switch (job.type) {
    case "render":
    case "deliver":
      await failItem(hub, job.itemId, `${job.type}: ${error}`);
      return;
    case "interpret":
      await db.prepare(`UPDATE reviews SET state = 'failed', error = ?1, lease_until = NULL, updated_at = ?2 WHERE id = ?3 AND state = 'pending'`)
        .bind(clip(error), hub.now(), job.reviewId)
        .run();
      await failItem(hub, job.itemId, `interpret: ${error}`);
      return;
    case "ink.observed":
      await db.batch([
        db.prepare(`UPDATE ink SET state = 'failed', error = ?1 WHERE item_id = ?2 AND sha256 = ?3 AND state = 'pending'`).bind(
          clip(error),
          job.itemId,
          job.sha256,
        ),
        eventStmt(hub, job.itemId, "ink.failed", `${job.sha256.slice(0, 12)}: ${error}`, true),
      ]);
      return;
    case "sink":
      await failDelivery(hub, job.deliveryId, error);
      return;
    case "device.poll":
      await kvSet(hub, POLL_STATUS_KEY, JSON.stringify({ at: hub.now(), ok: false, error: clip(error, 300) }));
      return;
    case "source.poll":
      await kvSet(hub, sourceStatusKey(job.source), JSON.stringify({ at: hub.now(), ok: false, error: clip(error, 300) }));
      return;
  }
}

/**
 * One message: ack on success; permanent errors mark the row failed and ack;
 * transient errors retry with backoff; the last allowed attempt marks the row
 * failed and retries once more so the queue moves the message to the DLQ.
 */
export async function handleMessage(hub: Hub, msg: Message<unknown>): Promise<void> {
  const parsed = Job.safeParse(msg.body);
  if (!parsed.success) {
    console.error(JSON.stringify({ msg: "dropping malformed job", id: msg.id, issues: parsed.error.issues.length }));
    msg.ack();
    return;
  }
  const job = parsed.data;
  try {
    await run(hub, job);
    msg.ack();
    return;
  } catch (e) {
    const error = errorMessage(e);
    console.error(JSON.stringify({ msg: "job failed", type: job.type, attempt: msg.attempts, error: clip(error, 300) }));
    try {
      if (isPermanent(e)) {
        await onGiveUp(hub, job, error);
        msg.ack();
      } else if (msg.attempts >= MAX_ATTEMPTS) {
        await onGiveUp(hub, job, `gave up after ${msg.attempts} attempts: ${error}`);
        msg.retry();
      } else {
        const asked = e instanceof RetryLater ? Math.min(e.retryAfterSeconds, MAX_RETRY_AFTER_S) : 0;
        const delaySeconds = Math.max(backoffSeconds(msg.attempts), asked);
        await onRetry(hub, job, error, msg.attempts, delaySeconds);
        msg.retry({ delaySeconds });
      }
    } catch (bookkeeping) {
      // D1 itself is failing: let the queue redeliver; state is re-read next time.
      console.error(JSON.stringify({ msg: "failure bookkeeping failed", type: job.type, error: errorMessage(bookkeeping) }));
      msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
    }
  }
}

/** Jobs that hold a whole PDF, page images or a review in memory. */
const HEAVY: ReadonlySet<string> = new Set(["deliver", "sink", "interpret"]);

/**
 * Light jobs run concurrently; heavy ones one at a time, so a batch of ten
 * never holds ten PDFs in a 128 MB isolate.
 */
export async function handleBatch(hub: Hub, batch: MessageBatch<unknown>): Promise<void> {
  const heavy = (m: Message<unknown>) => HEAVY.has((m.body as { type?: string } | null)?.type ?? "");
  const light = Promise.all(batch.messages.filter((m) => !heavy(m)).map((m) => handleMessage(hub, m)));
  for (const m of batch.messages.filter(heavy)) await handleMessage(hub, m);
  await light;
}
