import type { BuildReview, ModelsConfig } from "@inkloop/core";
import { loadConfig, type HubConfig, type SinkEntry } from "./config.ts";
import type { Env } from "./env.ts";
import { effectiveRoutes, effectiveSinks, type Routes } from "./routing.ts";

/** Everything that differs between production and tests. */
export interface Deps {
  buildReview: BuildReview;
  /** Outbound HTTP (Dropbox, sinks). */
  fetch: typeof fetch;
  now: () => number;
}

/** Per-invocation context handed to every handler. */
export interface Hub {
  env: Env;
  config: HubConfig;
  /** Sinks by name, including implicit ones (src/routing.ts). */
  sinks: Record<string, SinkEntry>;
  /** Effective sinks per profile, defaults applied. */
  routes: Routes;
  deps: Deps;
  now(): number;
}

/** Throws ConfigError when INKLOOP_CONFIG is invalid. */
export function makeHub(env: Env, deps: Deps): Hub {
  const config = loadConfig(env);
  const sinks = effectiveSinks(config, env);
  return { env, config, sinks, routes: effectiveRoutes(config, env, sinks), deps, now: deps.now };
}

export function modelsConfig(hub: Hub): ModelsConfig {
  return {
    ...hub.config.models,
    anthropicApiKey: hub.env.ANTHROPIC_API_KEY || undefined,
    geminiApiKey: hub.env.GEMINI_API_KEY || undefined,
  };
}

export const defaultDeps = (buildReview: BuildReview): Deps => ({
  buildReview,
  fetch: (input, init) => fetch(input, init),
  now: Date.now,
});
