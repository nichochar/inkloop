import { z } from "zod";
import type { Hub } from "../context.ts";

/** Messages on the `inkloop-jobs` queue. Each carries ids only; handlers re-read D1. */
export const Job = z.discriminatedUnion("type", [
  z.object({ type: z.literal("render"), itemId: z.string() }),
  z.object({ type: z.literal("deliver"), itemId: z.string() }),
  z.object({ type: z.literal("device.poll") }),
  z.object({ type: z.literal("ink.observed"), itemId: z.string(), sha256: z.string() }),
  z.object({ type: z.literal("interpret"), itemId: z.string(), reviewId: z.string() }),
  z.object({ type: z.literal("sink"), deliveryId: z.string() }),
  z.object({ type: z.literal("source.poll"), source: z.string() }),
]);
export type Job = z.infer<typeof Job>;

/**
 * Must equal `max_retries` of the consumer in wrangler.jsonc (a test checks
 * this). A message is delivered at most 1 + QUEUE_MAX_RETRIES times.
 */
export const QUEUE_MAX_RETRIES = 5;
export const MAX_ATTEMPTS = QUEUE_MAX_RETRIES + 1;

/** 15 s, 30 s, 60 s, 120 s, 240 s: the whole budget fits inside the cron's stuck thresholds. */
export function backoffSeconds(attempts: number): number {
  return Math.min(15 * 2 ** Math.max(0, attempts - 1), 300);
}

/**
 * Enqueue after the D1 write that makes the job meaningful. A failed send is
 * logged, not thrown: the row is already durable and the cron re-enqueues it.
 */
export async function enqueue(hub: Hub, ...jobs: Job[]): Promise<void> {
  if (jobs.length === 0) return;
  try {
    if (jobs.length === 1) await hub.env.JOBS.send(jobs[0]!, { contentType: "json" });
    else await hub.env.JOBS.sendBatch(jobs.map((body) => ({ body, contentType: "json" as const })));
  } catch (e) {
    console.error(JSON.stringify({ msg: "enqueue failed; cron will recover", jobs: jobs.map((j) => j.type), error: String(e) }));
  }
}
