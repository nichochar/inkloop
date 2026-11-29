import type { ModelsConfig } from "@inkloop/core";
import { anthropicProvider } from "./anthropic.ts";
import { geminiProvider } from "./gemini.ts";
import type { FetchLike, Provider } from "./types.ts";

export * from "./types.ts";
export { anthropicProvider, type AnthropicClientLike, type AnthropicProviderOptions } from "./anthropic.ts";
export { geminiProvider, type GeminiProviderOptions } from "./gemini.ts";

/** Returns the provider that serves `modelId`, or null when its vendor is unknown or its key is missing. */
export type ProviderResolver = (modelId: string) => Provider | null;

export function defaultResolver(models: ModelsConfig, opts: { fetch?: FetchLike; timeoutMs?: number } = {}): ProviderResolver {
  let anthropic: Provider | undefined;
  let gemini: Provider | undefined;
  return (modelId) => {
    if (modelId.startsWith("claude-")) {
      if (!models.anthropicApiKey) return null;
      anthropic ??= anthropicProvider({ apiKey: models.anthropicApiKey, fetch: opts.fetch, timeoutMs: opts.timeoutMs });
      return anthropic;
    }
    if (modelId.startsWith("gemini-")) {
      if (!models.geminiApiKey) return null;
      gemini ??= geminiProvider({ apiKey: models.geminiApiKey, fetch: opts.fetch, timeoutMs: opts.timeoutMs });
      return gemini;
    }
    return null;
  };
}
