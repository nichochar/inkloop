import type { z } from "zod";
import type { CompleteRequest, FailureReason, Provider } from "./providers/types.ts";

export type ModelAnswer<T> =
  | { ok: true; value: T; model: string; degraded?: string }
  | { ok: false; reason: FailureReason; detail?: string };

/**
 * One model call with a single retry. Every failure (refusal, truncation,
 * timeout, API error, off-schema output) is retried once, then reported as
 * "no answer" so the caller can never confuse it with an empty reading.
 */
export async function callModel<T>(
  provider: Provider,
  req: CompleteRequest,
  schema: z.ZodType<T>,
  /** Told when an answer came back only after the provider dropped optional settings. */
  notice?: (message: string) => void,
): Promise<ModelAnswer<T>> {
  let last: ModelAnswer<T> = { ok: false, reason: "api_error" };
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await provider.complete(req);
    } catch (err) {
      // Providers are meant to return failures, but a thrown error must not lose the review either.
      last = { ok: false, reason: "api_error", detail: err instanceof Error ? err.name : "thrown" };
      continue;
    }
    if (!res.ok) {
      last = res;
      continue;
    }
    const parsed = schema.safeParse(res.json);
    if (parsed.success) {
      if (res.degraded) notice?.(`${req.model}: ${res.degraded}`);
      return { ok: true, value: parsed.data, model: res.model, ...(res.degraded ? { degraded: res.degraded } : {}) };
    }
    last = { ok: false, reason: "invalid_output", detail: "off-schema" };
  }
  return last;
}
