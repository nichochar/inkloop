/**
 * The one call shape interpret needs from any vision model: a system prompt,
 * a user turn of text and PNG images, a JSON schema the answer must follow.
 * Providers translate it to their API and fold every way a call can go wrong
 * into `{ ok: false, reason }`, so callers never mistake a failure for an
 * empty answer.
 */

export type JsonSchema = { [key: string]: unknown };

export type UserPart =
  | { type: "text"; text: string }
  /** `detail: "high"` asks the provider for its highest image resolution (crops of handwriting). */
  | { type: "image"; png: Uint8Array; detail?: "high" | "default" };

/**
 * How much the model may think before answering. "minimal" is the least the
 * API allows (transcription: research found more reasoning makes literal
 * reading worse); "low" leaves a little room (grouping marks on a page).
 */
export type Reasoning = "minimal" | "low";

export interface CompleteRequest {
  model: string;
  system: string;
  user: UserPart[];
  schema: JsonSchema;
  maxTokens: number;
  reasoning: Reasoning;
}

export type FailureReason =
  /** The model declined (Anthropic `refusal`, Gemini safety/recitation/blocklist finishes). */
  | "refusal"
  /** Output cut off by the token limit. */
  | "truncated"
  | "timeout"
  /** HTTP or network error, rate limit, server error. */
  | "api_error"
  /** The response was not JSON matching the schema. */
  | "invalid_output";

export type CompleteResult =
  | {
      ok: true;
      json: unknown;
      /** Model that actually answered (may differ after a server-side fallback). */
      model: string;
      /** Set when the provider had to drop optional tuning (e.g. image resolution) to get an answer; says what was dropped. */
      degraded?: string;
    }
  | { ok: false; reason: FailureReason; detail?: string };

export interface Provider {
  complete(req: CompleteRequest): Promise<CompleteResult>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
