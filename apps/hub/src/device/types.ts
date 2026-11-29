import type { ItemRow } from "../db.ts";

/** A `.mark` sidecar that appeared or changed on the device side. */
export interface InkChange {
  /** File name, e.g. `Cache plan [a1b2c3].pdf.mark`. */
  name: string;
  path: string;
  rev: string | null;
  download(): Promise<Uint8Array>;
}

export interface DeviceTransport {
  readonly name: "dropbox" | "plugin";
  /** Push a PDF to the device. Null when the device fetches PDFs itself (plugin). */
  put(item: ItemRow, pdf: Uint8Array): Promise<{ filename: string } | null>;
  /**
   * Sidecar changes since `cursor` (null: start with a full listing). Absent
   * when ink arrives by upload instead (plugin).
   */
  poll?(cursor: string | null): Promise<{ changes: InkChange[]; cursor: string | null }>;
}
