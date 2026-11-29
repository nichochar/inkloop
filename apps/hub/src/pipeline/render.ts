import { deviceFilename } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { addEvent, getItem, transition } from "../db.ts";
import { deliveryTransport } from "../device/index.ts";
import { enqueue } from "./jobs.ts";

/** received -> rendered: press typesets the stored source into PDF, page images and layout map. */
export async function render(hub: Hub, itemId: string): Promise<void> {
  const item = await getItem(hub, itemId);
  if (!item || item.status !== "received") return;
  const result = await hub.env.PRESS.typeset({
    itemId: item.id,
    docId: item.doc_id,
    title: item.title,
    kind: item.kind,
    profile: item.profile,
    revision: item.revision,
    contentType: item.content_type,
    date: new Date(item.created_at).toISOString().slice(0, 10),
    ...(item.source_label ? { sourceLabel: item.source_label } : {}),
  });
  for (const w of result.warnings) await addEvent(hub, item.id, "render.warning", w);
  // A guessed title gives way to the one press found in the source (article headline, front matter).
  const better = item.title_derived && result.sourceTitle?.trim() ? result.sourceTitle.trim().slice(0, 200) : null;
  const title = better ?? item.title;
  const moved = await transition(hub, item.id, ["received"], "rendered", `${result.pages} pages, ${result.pdfBytes} bytes`, {
    title,
    pages: result.pages,
    device_filename: deviceFilename(title, item.doc_id),
  });
  // The plugin fetches PDFs itself, so there is nothing to push.
  if (moved && deliveryTransport(hub).name === "dropbox") await enqueue(hub, { type: "deliver", itemId: item.id });
}
