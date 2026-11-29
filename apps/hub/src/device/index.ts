import type { Hub } from "../context.ts";
import { dropboxConfigured } from "../env.ts";
import { dropboxTransport } from "./dropbox.ts";
import type { DeviceTransport } from "./types.ts";

/** The Manta plugin fetches PDFs over `/v1/device/*`; nothing is pushed. */
const pluginTransport: DeviceTransport = {
  name: "plugin",
  async put() {
    return null;
  },
};

/** The transport that delivers PDFs, per `device.delivery`. */
export function deliveryTransport(hub: Hub): DeviceTransport {
  return hub.config.device.delivery === "dropbox" ? dropboxTransport(hub) : pluginTransport;
}

/**
 * Transports to poll for sidecars. Ink is accepted from either path, so Dropbox
 * is watched whenever it is configured, even when the plugin delivers.
 */
export function pollingTransports(hub: Hub): DeviceTransport[] {
  return dropboxConfigured(hub.env) ? [dropboxTransport(hub)] : [];
}
