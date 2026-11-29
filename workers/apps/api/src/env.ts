import type { SyncRpc } from "@inkloop/shared";

/**
 * inkloop-api bindings. Deliberately NO Dropbox credential of any kind here:
 * no DROPBOX_REFRESH_TOKEN, DROPBOX_APP_KEY or DROPBOX_APP_SECRET. Webhook
 * signatures are verified on inkloop-sync, which holds the app secret.
 */
export interface ApiEnv {
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  /** Service binding (RPC) to inkloop-sync: submit(ticket_id), poke(raw_body, sig). */
  SYNC: SyncRpc;
  /** HMAC key for /v1/files/<signed> links. Secret; not a Dropbox credential. */
  FILE_SIGNING_KEY: string;
  /** Optional absolute base for links (defaults to the request origin). */
  PUBLIC_BASE_URL?: string;
}
