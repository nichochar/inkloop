import type { z } from "zod";
import type { Review } from "@inkloop/core";
import type { Hub } from "../context.ts";
import type { Env } from "../env.ts";
import type { DeliveryRow, ItemRow } from "../db.ts";
import type { ReviewLinks } from "../links.ts";

export interface SinkContext {
  hub: Hub;
  delivery: DeliveryRow;
  /** Absolute URLs for the review; file links are signed when FILE_SIGNING_KEY is set. */
  links: ReviewLinks;
  /** Bytes of a file in the review folder (`annotated.pdf`, `notes.md`, `crops/a1.png`...), or null. */
  readReviewFile(name: string): Promise<Uint8Array | null>;
  /**
   * Persist a partial receipt now (e.g. the id of a page created before the
   * rest failed). A retry sees it as `delivery.receipt` and can resume or clean up.
   */
  saveProgress(receipt: Record<string, unknown>): Promise<void>;
}

export interface SinkResult {
  ok: boolean;
  /** Only meaningful when !ok: true for transient failures (network, 5xx, 429). */
  retryable?: boolean;
  /** With `retryable`: the service asked to wait this long (Retry-After, rate-limit reset). */
  retryAfterSeconds?: number;
  /** Stored on the delivery row, e.g. a comment URL or page id. */
  receipt?: Record<string, unknown>;
  error?: string;
}

/**
 * A sink pushes a finished review somewhere. `options` validates the sink's
 * entry in `INKLOOP_CONFIG.sinks` (checked at config load, so typos fail fast).
 * `deliver` must be idempotent per `ctx.delivery.id`: a retry after a timeout
 * may follow a delivery that actually landed.
 */
export interface Sink<O extends { type: string } = { type: string }> {
  type: string;
  options: z.ZodType<O>;
  deliver(ctx: SinkContext, review: Review, item: ItemRow, target: O & { name: string }): Promise<SinkResult>;
  /**
   * Why this configured sink cannot deliver at all (a missing allowlist,
   * secret...), or null. Shown in /healthz; naming it in `reply_to` is a 400.
   */
  problem?(target: O, env: Env): string | null;
}

/** Wraps a typed sink so the registry can hold sinks with different option types. */
export function defineSink<O extends { type: string }>(sink: Sink<O>): Sink {
  return sink as unknown as Sink;
}
