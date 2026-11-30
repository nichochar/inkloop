import type { PressService } from "@inkloop/core";
import type { Job } from "./pipeline/jobs.ts";

/** Bindings and secrets of the `inkloop-hub` Worker (see wrangler.jsonc). */
export interface Env {
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  JOBS: Queue<Job>;
  /** Service binding to `inkloop-press`, called over RPC. */
  PRESS: PressService;

  /** Non-secret settings as one JSON object, parsed by `loadConfig`. */
  INKLOOP_CONFIG?: string;

  INKLOOP_ADMIN_TOKEN?: string;
  /**
   * Proves the owner on the OAuth approval page (`/oauth/authorize`). Without
   * it (or when shorter than OWNER_PASSWORD_MIN), no client can be approved.
   */
  OWNER_PASSWORD?: string;
  FILE_SIGNING_KEY?: string;
  DROPBOX_APP_KEY?: string;
  DROPBOX_REFRESH_TOKEN?: string;
  DROPBOX_APP_SECRET?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GITHUB_TOKEN?: string;
  NOTION_TOKEN?: string;
  WEBHOOK_SECRET?: string;
}

/** Optional secrets. `/healthz` reports which are set (names only). */
export const SECRET_NAMES = [
  "INKLOOP_ADMIN_TOKEN",
  "OWNER_PASSWORD",
  "FILE_SIGNING_KEY",
  "DROPBOX_APP_KEY",
  "DROPBOX_REFRESH_TOKEN",
  "DROPBOX_APP_SECRET",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GITHUB_TOKEN",
  "NOTION_TOKEN",
  "WEBHOOK_SECRET",
] as const satisfies readonly (keyof Env)[];

export function hasSecret(env: Env, name: (typeof SECRET_NAMES)[number]): boolean {
  const v = env[name];
  return typeof v === "string" && v.length > 0;
}

export function dropboxConfigured(env: Env): boolean {
  return hasSecret(env, "DROPBOX_APP_KEY") && hasSecret(env, "DROPBOX_REFRESH_TOKEN");
}
