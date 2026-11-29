/**
 * inkloop-sync — private Worker. No route, no workers.dev URL (workers_dev =
 * false, preview_urls = false); only inkloop-api reaches it, over a service
 * binding (RPC). The production Worker has no public URL at all.
 *
 * RPC surface (all of it):
 *   submit(ticket_id)          -> queue typeset (+ delivery unless shadow)
 *   poke(raw_body, signature)  -> verify X-Dropbox-Signature (if the app secret is
 *                                 configured), then arm the coordinator alarm
 * Plus a Cron trigger (every 10 min) as the full-scan safety net.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { verifyDropboxSignature, type SyncRpc } from "@inkloop/shared";
import type { SyncEnv } from "./env";

export { SyncCoordinator } from "./coordinator";
export type { SyncEnv } from "./env";

export function coordinator(env: SyncEnv) {
  const name = `dropbox:${env.DROPBOX_ACCOUNT_LABEL || "default"}`;
  return env.SYNC_DO.get(env.SYNC_DO.idFromName(name));
}

/** Shared by the RPC entrypoint and tests. */
export async function handlePoke(env: SyncEnv, rawBody: string, signature: string | null): Promise<{ accepted: boolean }> {
  if (typeof rawBody !== "string" || rawBody.length > 64 * 1024) return { accepted: false };
  if (env.DROPBOX_APP_SECRET) {
    if (!(await verifyDropboxSignature(env.DROPBOX_APP_SECRET, rawBody, signature))) {
      console.warn("inkloop-sync: dropping webhook poke with a bad X-Dropbox-Signature");
      return { accepted: false };
    }
  }
  // Without an app secret a forged poke can only cause one extra, coalesced
  // list_folder/continue: it reads nothing new and writes nothing.
  await coordinator(env).poke();
  return { accepted: true };
}

export default class SyncWorker extends WorkerEntrypoint<SyncEnv> implements SyncRpc {
  async submit(ticketId: string): Promise<void> {
    await coordinator(this.env).submit(ticketId);
  }

  async poke(rawBody: string, signature: string | null): Promise<{ accepted: boolean }> {
    return handlePoke(this.env, rawBody, signature);
  }

  override async scheduled(_controller: ScheduledController): Promise<void> {
    await coordinator(this.env).cron();
  }

  /** There is no public HTTP surface. */
  override async fetch(_req: Request): Promise<Response> {
    return new Response("not found", { status: 404 });
  }
}
