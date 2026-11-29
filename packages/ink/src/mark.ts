import { measureInk, type InkPage } from "./inkpage.ts";
import { colorTable, decodeRattaRle, RleError } from "./rle.ts";

/**
 * Supernote X-series container parser (`.mark` sidecars, and `.note` files,
 * which share the layout). Port of the parts of supernotelib 0.7.3 (Apache-2.0,
 * https://github.com/jya-dev/supernote-tool) that matter for ink: see NOTICE.
 *
 * Layout: 4-byte file type (`mark`/`note`), 20-byte signature
 * `SN_FILE_VER_YYYYNNNN`, then blocks, each a little-endian u32 length followed
 * by that many bytes. The last 4 bytes of the file are the footer block's
 * address. Metadata blocks are `<KEY:VALUE>` sequences. The footer maps
 * `FILE_FEATURE` to the header block and `PAGE<n>` to page blocks; in a `.mark`
 * `n` is the 1-based PDF page and only inked pages appear (PLAT-7, verified on
 * device). A page block maps layer slots (MAINLAYER, LAYER1..3, BGLAYER) to
 * layer blocks, whose `LAYERBITMAP` is the address of a RATTA_RLE bitmap.
 */

export type MarkErrorCode =
  /** Not a Supernote X-series file at all. */
  | "not-supernote"
  /** The file ends before a structure it points to. */
  | "truncated"
  /** Structure is present but inconsistent (bad address, bitmap of the wrong size...). */
  | "corrupt"
  /** A valid file using a feature this parser does not handle (landscape page, non-RLE ink layer...). */
  | "unsupported"
  /** Over the size limits that keep a Worker inside its memory budget. */
  | "too-large"
  /** The ink does not fit the document it was paired with (ink on a page the PDF does not have). */
  | "mismatch";

export class MarkError extends Error {
  override name = "MarkError";
  readonly code: MarkErrorCode;
  constructor(code: MarkErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/** Signatures supernotelib 0.7.3 knows. Newer ones matching the pattern are read as the latest ("loose" policy). */
export const KNOWN_SIGNATURES = [
  "SN_FILE_VER_20200001",
  "SN_FILE_VER_20200005",
  "SN_FILE_VER_20200006",
  "SN_FILE_VER_20200007",
  "SN_FILE_VER_20200008",
  "SN_FILE_VER_20210009",
  "SN_FILE_VER_20210010",
  "SN_FILE_VER_20220011",
  "SN_FILE_VER_20220013",
  "SN_FILE_VER_20230014",
  "SN_FILE_VER_20230015",
  "SN_FILE_VER_20260016",
] as const;

/** First format version whose RLE uses the X2 grey codes (supernotelib `supports_highres_grayscale`). */
const X2_GREYS_FROM_VERSION = 20230015;

/** 64 MiB: a heavily inked 10-page Manta sidecar is a few MB; anything this large is not a sidecar. */
export const MAX_MARK_BYTES = 64 * 1024 * 1024;
const MAX_PAGES = 10_000;
const LAYER_SLOTS = ["MAINLAYER", "LAYER1", "LAYER2", "LAYER3", "BGLAYER"] as const;
const SIGNATURE_RE = /^SN_FILE_VER_(\d{8})$/;
const PAGE_KEY_RE = /^PAGE(\d{1,6})$/;
const HORIZONTAL_ORIENTATIONS = new Set(["1090", "1270"]);

/** Screen size by `APPLY_EQUIPMENT`. Only the Manta (N5) differs from the 1404x1872 of every other X-series device. */
function screenSize(equipment: string | null): { width: number; height: number } {
  return equipment === "N5" ? { width: 1920, height: 2560 } : { width: 1404, height: 1872 };
}

export interface MarkLayerInfo {
  /** Layer slot from the page block, which is also the name LAYERSEQ uses. */
  slot: string;
  type: string | null;
  protocol: string | null;
  visible: boolean;
  bitmapAddress: number;
}

export interface MarkPageInfo {
  /** 1-based PDF page number from the footer key. */
  page: number;
  landscape: boolean;
  /** Ink layers in paint order, bottom first. The background layer is never included. */
  layers: MarkLayerInfo[];
}

export type Meta = Map<string, string[]>;

/**
 * A parsed container. Holds the file bytes; bitmaps are decoded only when a page
 * is asked for, one page at a time.
 */
export class MarkFile {
  readonly status: "ok" | "empty";
  readonly fileType: "mark" | "note" | null;
  readonly signature: string | null;
  /** False when the signature matched the pattern but is newer than any supernotelib knows. */
  readonly signatureKnown: boolean;
  readonly equipment: string | null;
  readonly width: number;
  readonly height: number;
  readonly header: Meta;
  readonly pages: readonly MarkPageInfo[];
  readonly #bytes: Uint8Array;
  readonly #x2: boolean;

  private constructor(init: {
    bytes: Uint8Array;
    fileType: "mark" | "note" | null;
    signature: string | null;
    signatureKnown: boolean;
    x2: boolean;
    header: Meta;
    pages: MarkPageInfo[];
  }) {
    this.#bytes = init.bytes;
    this.#x2 = init.x2;
    this.fileType = init.fileType;
    this.signature = init.signature;
    this.signatureKnown = init.signatureKnown;
    this.header = init.header;
    this.equipment = first(init.header, "APPLY_EQUIPMENT");
    const size = screenSize(this.equipment);
    this.width = size.width;
    this.height = size.height;
    this.pages = init.pages;
    this.status = init.pages.length === 0 ? "empty" : "ok";
  }

  /**
   * Parse the container. A zero-byte file (the device writes one when a PDF is
   * merely opened) and a valid file without pages give `status: "empty"`.
   * Anything malformed throws MarkError; nothing here reads out of bounds,
   * loops without consuming input, or allocates in proportion to a value read
   * from the file.
   */
  static parse(bytes: Uint8Array): MarkFile {
    if (bytes.length === 0) {
      return new MarkFile({ bytes, fileType: null, signature: null, signatureKnown: false, x2: true, header: new Map(), pages: [] });
    }
    if (bytes.length > MAX_MARK_BYTES) throw new MarkError("too-large", `${bytes.length} bytes`);
    if (bytes.length < 28) throw new MarkError("truncated", `${bytes.length} bytes is shorter than the file header`);

    const fileType = ascii(bytes, 0, 4);
    if (fileType !== "mark" && fileType !== "note") throw new MarkError("not-supernote", "missing mark/note file type");
    const signature = ascii(bytes, 4, 20);
    const sigMatch = SIGNATURE_RE.exec(signature);
    if (!sigMatch) throw new MarkError("not-supernote", "missing SN_FILE_VER signature");
    const signatureKnown = (KNOWN_SIGNATURES as readonly string[]).includes(signature);
    const x2 = (signatureKnown ? Number(sigMatch[1]) : Number(KNOWN_SIGNATURES.at(-1)!.slice(-8))) >= X2_GREYS_FROM_VERSION;

    const footerAddress = u32(bytes, bytes.length - 4);
    const footer = readMeta(bytes, footerAddress, "footer");
    const headerAddress = address(first(footer, "FILE_FEATURE"), "FILE_FEATURE");
    const header = readMeta(bytes, headerAddress, "header");

    const pageEntries: { page: number; address: number }[] = [];
    for (const [key, values] of footer) {
      const m = PAGE_KEY_RE.exec(key);
      if (!m) continue;
      if (values.length !== 1) throw new MarkError("corrupt", `footer key ${key} appears ${values.length} times`);
      const page = Number(m[1]);
      if (page < 1) throw new MarkError("corrupt", `page number ${page}`);
      pageEntries.push({ page, address: address(values[0], key) });
    }
    if (pageEntries.length > MAX_PAGES) throw new MarkError("too-large", `${pageEntries.length} pages`);
    pageEntries.sort((a, b) => a.page - b.page);
    for (let i = 1; i < pageEntries.length; i++) {
      if (pageEntries[i]!.page === pageEntries[i - 1]!.page) {
        throw new MarkError("corrupt", `page ${pageEntries[i]!.page} listed twice`);
      }
    }
    const pages = pageEntries.map((e) => readPage(bytes, e.page, e.address));
    return new MarkFile({ bytes, fileType, signature, signatureKnown, x2, header, pages });
  }

  /** Decode one page's ink (all visible ink layers flattened). `page` is the 1-based PDF page. */
  decodePage(page: number): InkPage {
    const info = this.pages.find((p) => p.page === page);
    if (!info) throw new RangeError(`page ${page} has no ink in this file`);
    if (info.landscape) {
      throw new MarkError("unsupported", `page ${page} was annotated in landscape; only portrait pages map onto the PDF`);
    }
    const data = new Uint8Array(this.width * this.height);
    const table = colorTable(this.#x2);
    for (const layer of info.layers) {
      if (!layer.visible || layer.bitmapAddress === 0) continue;
      if (layer.protocol !== "RATTA_RLE") {
        throw new MarkError("unsupported", `page ${page} layer ${layer.slot} uses protocol ${layer.protocol ?? "(none)"}`);
      }
      const bitmap = readBlock(this.#bytes, layer.bitmapAddress, `page ${page} ${layer.slot} bitmap`);
      try {
        decodeRattaRle(bitmap, table, data);
      } catch (e) {
        if (e instanceof RleError) throw new MarkError("corrupt", `page ${page} ${layer.slot}: ${e.message}`);
        throw e;
      }
    }
    const { inkPixels, bbox } = measureInk(this.width, this.height, data);
    return { page, width: this.width, height: this.height, data, inkPixels, bbox };
  }

  /** Decode inked pages one at a time, in page order, skipping pages whose layers hold no ink. */
  *inkPages(): Generator<InkPage> {
    for (const p of this.pages) {
      const ink = this.decodePage(p.page);
      if (ink.inkPixels > 0) yield ink;
    }
  }
}

function readPage(bytes: Uint8Array, page: number, pageAddress: number): MarkPageInfo {
  const meta = readMeta(bytes, pageAddress, `page ${page}`);
  const layers = new Map<string, Meta>();
  for (const slot of LAYER_SLOTS) {
    const v = first(meta, slot);
    if (v === null) continue;
    const addr = address(v, `page ${page} ${slot}`);
    layers.set(slot, addr === 0 ? new Map() : readMeta(bytes, addr, `page ${page} ${slot}`));
  }
  const visibility = layerVisibility(first(meta, "LAYERINFO"), layers);
  const seq = first(meta, "LAYERSEQ");
  // supernotelib draws only the layers named in LAYERSEQ (top first). A page
  // without it would render blank there; falling back to the slot order keeps
  // the ink rather than silently dropping it.
  const order = seq ? seq.split(",").map((s) => s.trim()) : ["MAINLAYER", "LAYER1", "LAYER2", "LAYER3"];
  const paint: MarkLayerInfo[] = [];
  const seen = new Set<string>();
  for (const slot of [...order].reverse()) {
    if (slot === "BGLAYER" || seen.has(slot)) continue;
    seen.add(slot);
    const lm = layers.get(slot);
    if (!lm) continue;
    const bitmap = first(lm, "LAYERBITMAP");
    paint.push({
      slot,
      type: first(lm, "LAYERTYPE"),
      protocol: first(lm, "LAYERPROTOCOL"),
      visible: visibility.get(slot) ?? false,
      bitmapAddress: bitmap === null ? 0 : address(bitmap, `page ${page} ${slot} LAYERBITMAP`),
    });
  }
  const orientation = first(meta, "ORIENTATION");
  return { page, landscape: orientation !== null && HORIZONTAL_ORIENTATIONS.has(orientation), layers: paint };
}

/**
 * Which layers are visible. With a LAYERINFO (JSON, sometimes base64, with `#`
 * standing in for `:`), the user's visibility toggles; without one (what a
 * `.mark` normally has), the layers of type MARK. Same rules as supernotelib's
 * ImageConverter.
 */
function layerVisibility(layerInfo: string | null, layers: Map<string, Meta>): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const parsed = layerInfo && layerInfo !== "none" ? parseLayerInfo(layerInfo.replaceAll("#", ":")) : null;
  if (!parsed) {
    for (const [slot, lm] of layers) out.set(slot, first(lm, "LAYERTYPE") === "MARK");
    return out;
  }
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as { isBackgroundLayer?: unknown; layerId?: unknown; isVisible?: unknown };
    const visible = e.isVisible === true;
    if (e.isBackgroundLayer === true) out.set("BGLAYER", visible);
    else if (e.layerId === 0) out.set("MAINLAYER", visible);
    else if (typeof e.layerId === "number") out.set(`LAYER${e.layerId}`, visible);
  }
  if (!out.has("MAINLAYER")) out.set("MAINLAYER", true);
  return out;
}

function parseLayerInfo(text: string): unknown[] | null {
  for (const candidate of [text, decodeBase64(text)]) {
    if (candidate === null) continue;
    try {
      const v: unknown = JSON.parse(candidate);
      if (Array.isArray(v)) return v;
    } catch {
      // not this encoding; try the next
    }
  }
  throw new MarkError("corrupt", "LAYERINFO is neither JSON nor base64 JSON");
}

function decodeBase64(text: string): string | null {
  try {
    return utf8.decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

const utf8 = new TextDecoder("utf-8");

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let s = "";
  for (let i = start; i < start + length; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

function first(meta: Meta, key: string): string | null {
  return meta.get(key)?.[0] ?? null;
}

function address(value: string | null | undefined, what: string): number {
  if (value === null || value === undefined || !/^\d{1,10}$/.test(value)) {
    throw new MarkError("corrupt", `${what} is not an address: ${String(value).slice(0, 40)}`);
  }
  return Number(value);
}

/** The payload of the length-prefixed block at `at`. Shares memory with `bytes`. */
function readBlock(bytes: Uint8Array, at: number, what: string): Uint8Array {
  // The final 4 bytes are the footer address, so no block may reach into them.
  const limit = bytes.length - 4;
  if (at < 24 || at + 4 > limit) throw new MarkError("corrupt", `${what} address ${at} is outside the file`);
  const length = u32(bytes, at);
  if (at + 4 + length > limit) throw new MarkError("truncated", `${what} (${length} bytes at ${at}) runs past the end`);
  return bytes.subarray(at + 4, at + 4 + length);
}

const META_RE = /<([^:<>]+):(.*?)>/g;

/** Parse a `<KEY:VALUE>...` block. Repeated keys keep every value in order, like supernotelib. */
function readMeta(bytes: Uint8Array, at: number, what: string): Meta {
  if (at === 0) return new Map();
  const text = utf8.decode(readBlock(bytes, at, what));
  const meta: Meta = new Map();
  for (const m of text.matchAll(META_RE)) {
    const key = m[1]!;
    const list = meta.get(key);
    if (list) list.push(m[2]!);
    else meta.set(key, [m[2]!]);
  }
  return meta;
}
