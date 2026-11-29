import { keys } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { getItem, transition } from "../db.ts";
import { deliveryTransport } from "../device/index.ts";

/** rendered -> delivered when the transport pushes; the plugin path waits for `/v1/device/ack`. */
export async function deliver(hub: Hub, itemId: string): Promise<void> {
  const item = await getItem(hub, itemId);
  if (!item || item.status !== "rendered") return;
  const transport = deliveryTransport(hub);
  const obj = await hub.env.ARTIFACTS.get(keys.pdf(item.id));
  if (!obj) throw new Error(`rendered PDF is missing at ${keys.pdf(item.id)}`);
  const put = await transport.put(item, new Uint8Array(await obj.arrayBuffer()));
  if (!put) return;
  await transition(hub, item.id, ["rendered"], "delivered", `${transport.name}: ${put.filename}`, {
    device_filename: put.filename,
    delivered_via: transport.name,
  });
}
