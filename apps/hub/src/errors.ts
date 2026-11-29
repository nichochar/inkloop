import { PRESS_REJECT_PREFIX } from "@inkloop/core";

/** A failure that retrying cannot fix (bad input, a conflicting file, missing configuration). */
export class PermanentError extends Error {
  override name = "PermanentError";
}

export function isPermanent(e: unknown): boolean {
  if (e instanceof PermanentError) return true;
  // RPC errors from press arrive as plain Errors; the prefix is the contract.
  return e instanceof Error && e.message.startsWith(PRESS_REJECT_PREFIX);
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A transient failure whose source said when to try again (HTTP Retry-After, rate-limit reset). */
export class RetryLater extends Error {
  override name = "RetryLater";
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message);
  }
}
