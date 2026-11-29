import type { SyncCoordinator } from "./coordinator";

/**
 * inkloop-sync bindings. This is the ONLY Worker that may hold Dropbox
 * credentials (set with `wrangler secret put`, never in wrangler.toml).
 */
export interface SyncEnv {
  SYNC_DO: DurableObjectNamespace<SyncCoordinator>;
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  /** Service binding to the inkloop-render Worker (fronts the Container). */
  RENDER?: Fetcher;
  /** Local dev only: talk to `inkloop serve` directly, e.g. http://127.0.0.1:8080 */
  RENDER_URL?: string;

  // --- secrets (inkloop-sync only) ---------------------------------------
  DROPBOX_APP_KEY?: string;
  DROPBOX_REFRESH_TOKEN?: string;
  /** Used only to verify X-Dropbox-Signature (and for non-PKCE refresh). */
  DROPBOX_APP_SECRET?: string;

  // --- vars -------------------------------------------------------------
  /** "1" (default) = shadow mode: never write under /Supernote. Set "0" only at cutover. */
  INKLOOP_SHADOW?: string;
  /** "1" = in shadow mode, still mirror reviews to /Inkloop/outbox/ (default "0": no Dropbox writes at all). */
  INKLOOP_SHADOW_OUTBOX?: string;
  DEBOUNCE_SECONDS?: string;
  /** Names the single coordinator DO (one per Dropbox account). */
  DROPBOX_ACCOUNT_LABEL?: string;
}

export function isShadow(env: SyncEnv): boolean {
  return (env.INKLOOP_SHADOW ?? "1").trim() !== "0";
}
