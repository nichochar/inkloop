import { DOC_ID_RE, parseDeviceFilename } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { addEvent, getItemByDocId, kvGet, kvSet } from "../db.ts";
import { DropboxError, NotFound } from "../device/dropbox-client.ts";
import { pollingTransports } from "../device/index.ts";
import { recordInk } from "../ink.ts";

export const cursorKey = (transport: string) => `device.cursor.${transport}`;

/**
 * Pull sidecar changes from every polling transport. Files that do not parse to
 * a known doc id are ignored; a sidecar revision already stored is not
 * downloaded again. The cursor is saved only after every change is stored, so
 * a crash replays the batch (dedupe makes that harmless) rather than skipping it.
 */
export async function pollDevice(hub: Hub): Promise<void> {
  for (const transport of pollingTransports(hub)) {
    const cursor = await kvGet(hub, cursorKey(transport.name));
    const { changes, cursor: next } = await transport.poll!(cursor);
    for (const change of changes) {
      const parsed = parseDeviceFilename(change.name);
      if (!parsed || !DOC_ID_RE.test(parsed.docId)) continue;
      const item = await getItemByDocId(hub, parsed.docId);
      if (!item) continue;
      if (change.rev) {
        const seen = await hub.env.DB.prepare(`SELECT 1 FROM ink WHERE item_id = ?1 AND device_rev = ?2`).bind(item.id, change.rev).first();
        if (seen) continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = await change.download();
      } catch (e) {
        // An oversized or vanished sidecar would otherwise block the cursor forever.
        if (e instanceof NotFound || (e instanceof DropboxError && e.status === 413)) {
          await addEvent(hub, item.id, "ink.rejected", e.message);
          continue;
        }
        throw e;
      }
      await recordInk(hub, item, bytes, { via: transport.name, path: change.path, rev: change.rev });
    }
    if (next !== cursor) await kvSet(hub, cursorKey(transport.name), next);
  }
}
