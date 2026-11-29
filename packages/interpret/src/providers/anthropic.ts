import Anthropic from "@anthropic-ai/sdk";
import { toBase64 } from "./base64.ts";
import type { CompleteRequest, CompleteResult, FetchLike, Provider, Reasoning } from "./types.ts";

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type ThinkingParam = Anthropic.Beta.Messages.BetaThinkingConfigParam;

/** The slice of the SDK client this provider uses, so tests can pass a fake. */
export interface AnthropicClientLike {
  beta: { messages: { create(params: CreateParams): Promise<Anthropic.Beta.Messages.BetaMessage> } };
}

export interface AnthropicProviderOptions {
  apiKey: string;
  /** Injected for tests; defaults to the global fetch. */
  fetch?: FetchLike;
  /** Replaces the SDK client entirely (tests). */
  client?: AnthropicClientLike;
  timeoutMs?: number;
}

/**
 * Lowest thinking each model accepts. Haiku 5.5 still takes `disabled` at low
 * effort; Sonnet 5.5 rejects `disabled` and offers `between_tools` (no thinking
 * before the answer) instead. Unknown models keep the API default (adaptive)
 * and rely on low effort.
 */
function thinkingFor(model: string, reasoning: Reasoning): ThinkingParam | undefined {
  if (reasoning === "low") return { type: "adaptive" };
  if (model === "claude-haiku-5-5") return { type: "disabled" };
  if (model === "claude-sonnet-5-5") return { type: "between_tools" };
  return undefined;
}

/**
 * Models that accept server-side refusal fallback. Haiku 5.5 has none (a
 * fallback list is a 400 there); Sonnet 5.5 routes declines by category.
 */
const SERVER_FALLBACK = new Set(["claude-sonnet-5-5"]);

export function anthropicProvider(opts: AnthropicProviderOptions): Provider {
  const client: AnthropicClientLike =
    opts.client ??
    new Anthropic({
      apiKey: opts.apiKey,
      // Retries are owned by interpret (one retry per call, counted as an attempt).
      maxRetries: 0,
      timeout: opts.timeoutMs ?? 90_000,
      ...(opts.fetch ? { fetch: opts.fetch as unknown as typeof globalThis.fetch } : {}),
    });

  return {
    async complete(req: CompleteRequest): Promise<CompleteResult> {
      const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = req.user.map((p) =>
        p.type === "text"
          ? { type: "text", text: p.text }
          : { type: "image", source: { type: "base64", media_type: "image/png", data: toBase64(p.png) } },
      );
      const thinking = thinkingFor(req.model, req.reasoning);
      const params: CreateParams = {
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [{ role: "user", content }],
        output_config: { effort: "low", format: { type: "json_schema", schema: req.schema } },
        ...(thinking ? { thinking } : {}),
        ...(SERVER_FALLBACK.has(req.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      };

      let msg: Anthropic.Beta.Messages.BetaMessage;
      try {
        msg = await client.beta.messages.create(params);
      } catch (err) {
        if (err instanceof Anthropic.APIConnectionTimeoutError) return { ok: false, reason: "timeout" };
        if (err instanceof Anthropic.APIError) return { ok: false, reason: "api_error", detail: `HTTP ${err.status ?? "?"}` };
        return { ok: false, reason: "api_error", detail: err instanceof Error ? err.name : "unknown" };
      }

      if (msg.stop_reason === "refusal") {
        return { ok: false, reason: "refusal", detail: msg.stop_details?.category ?? undefined };
      }
      if (msg.stop_reason === "max_tokens" || msg.stop_reason === "model_context_window_exceeded") {
        return { ok: false, reason: "truncated" };
      }
      if (msg.stop_reason !== "end_turn") {
        return { ok: false, reason: "invalid_output", detail: `stop_reason ${msg.stop_reason}` };
      }
      const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      try {
        return { ok: true, json: JSON.parse(text), model: msg.model };
      } catch {
        return { ok: false, reason: "invalid_output", detail: "not JSON" };
      }
    },
  };
}
