import { deviceFilename } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { dropboxConfigured } from "../env.ts";
import type { ItemRow } from "../db.ts";
import { PermanentError } from "../errors.ts";
import { joinPath } from "../lib/allowlist.ts";
import { dropboxContentHash } from "../lib/crypto.ts";
import { DropboxClient, listChanges, RemoteConflict, type DbxEntry } from "./dropbox-client.ts";
import type { DeviceTransport, InkChange } from "./types.ts";

/** Largest `.mark` the hub will download or accept. */
export const MAX_MARK_BYTES = 32 * 1024 * 1024;

export function dropboxClient(hub: Hub): DropboxClient {
  if (!dropboxConfigured(hub.env)) throw new PermanentError("Dropbox is not configured (DROPBOX_APP_KEY, DROPBOX_REFRESH_TOKEN)");
  return new DropboxClient({
    creds: { appKey: hub.env.DROPBOX_APP_KEY!, refreshToken: hub.env.DROPBOX_REFRESH_TOKEN! },
    deviceFolder: hub.config.device.folder,
    inboxFolder: hub.config.inbox_folder,
    fetch: hub.deps.fetch,
    now: hub.deps.now,
  });
}

/**
 * PDFs are added to the device folder (never overwritten); sidecars are found
 * through a persisted `list_folder` cursor over the same folder, recursively.
 */
export function dropboxTransport(hub: Hub): DeviceTransport {
  const folder = hub.config.device.folder;
  const client = () => dropboxClient(hub);

  const changesFrom = (c: DropboxClient, entries: DbxEntry[]): InkChange[] =>
    entries
      .filter((e) => e.tag === "file" && e.name.endsWith(".pdf.mark"))
      .map((e) => ({ name: e.name, path: e.path, rev: e.rev ?? null, download: () => c.download(e.path, MAX_MARK_BYTES) }));

  return {
    name: "dropbox",

    async put(item: ItemRow, pdf: Uint8Array) {
      const c = client();
      const filename = deviceFilename(item.title, item.doc_id);
      const path = joinPath(folder, filename);
      try {
        await c.upload(path, pdf);
      } catch (e) {
        if (!(e instanceof RemoteConflict)) throw e;
        // A retry after an upload that landed (or a plugin fetch of the same
        // PDF) finds identical bytes: that is success. Anything else is a real
        // collision, and the hub never overwrites.
        const existing = await c.getMetadata(path);
        if (existing?.contentHash && existing.contentHash === (await dropboxContentHash(pdf))) return { filename };
        throw new PermanentError(`a different file already exists at ${path}; refusing to overwrite`);
      }
      return { filename };
    },

    async poll(cursorJson: string | null) {
      const c = client();
      const { entries, cursor } = await listChanges(c, folder, true, cursorJson);
      return { changes: changesFrom(c, entries), cursor };
    },
  };
}
