import { convertIndexedToRgb, decode, encode } from "fast-png";

/**
 * PNG via fast-png (pure JS, zlib by fflate): no WASM to instantiate and no
 * native code, so it runs unchanged in Workers and Node. Encoding uses zlib
 * level 6 with filter-free rows (fast-png's only mode), which is the fastest
 * option measured for these mostly-white pages; see the README for timings.
 */

export interface GrayImage {
  width: number;
  height: number;
  /** One byte per pixel, 0 black .. 255 white. */
  data: Uint8Array;
}

export interface RgbImage {
  width: number;
  height: number;
  /** Three bytes per pixel. */
  data: Uint8Array;
}

/** Larger than any page this package draws (a Manta page is 4.9 Mpx); refuses decompression bombs before allocating. */
export const MAX_PNG_PIXELS = 25_000_000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export class PngError extends Error {
  override name = "PngError";
}

/** Decode any PNG (grey, grey+alpha, RGB, RGBA, indexed; 1..16 bit) to 8-bit grey, alpha flattened onto white. */
export function decodeGray(png: Uint8Array): GrayImage {
  if (png.length < 24 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) throw new PngError("not a PNG");
  const width = readU32BE(png, 16);
  const height = readU32BE(png, 20);
  if (width === 0 || height === 0 || width * height > MAX_PNG_PIXELS) throw new PngError(`refusing a ${width}x${height} PNG`);
  const img = decode(png);
  const n = img.width * img.height;
  const out = new Uint8Array(n);
  if (img.palette) {
    const rgb = convertIndexedToRgb(img);
    const ch = img.palette[0]?.length ?? 3;
    for (let i = 0; i < n; i++) {
      const o = i * ch;
      const grey = luma(rgb[o]!, rgb[o + 1]!, rgb[o + 2]!);
      out[i] = ch === 4 ? overWhite(grey, rgb[o + 3]!) : grey;
    }
    return { width: img.width, height: img.height, data: out };
  }
  const ch = img.channels;
  const src = img.data;
  const sample = samplerFor(img.depth, img.width, ch, src);
  for (let i = 0; i < n; i++) {
    const o = i * ch;
    const grey = ch >= 3 ? luma(sample(o), sample(o + 1), sample(o + 2)) : sample(o);
    out[i] = ch === 2 || ch === 4 ? overWhite(grey, sample(o + ch - 1)) : grey;
  }
  return { width: img.width, height: img.height, data: out };
}

export function encodeRgb(img: RgbImage): Uint8Array {
  return encode({ width: img.width, height: img.height, data: img.data, channels: 3, depth: 8 });
}

/** Reads sample `k` (0-based, in channel order) as 0..255 whatever the bit depth; sub-byte rows are byte-padded. */
function samplerFor(depth: number, width: number, channels: number, src: ArrayLike<number>): (k: number) => number {
  if (depth === 8) return (k) => src[k]!;
  if (depth === 16) return (k) => src[k]! >> 8;
  const perRow = width * channels;
  const rowBytes = Math.ceil((perRow * depth) / 8);
  const max = (1 << depth) - 1;
  return (k) => {
    const row = Math.floor(k / perRow);
    const bit = (k - row * perRow) * depth;
    const byte = src[row * rowBytes + (bit >> 3)]!;
    const v = (byte >> (8 - depth - (bit & 7))) & max;
    return Math.round((v * 255) / max);
  };
}

function luma(r: number, g: number, b: number): number {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

function overWhite(grey: number, alpha: number): number {
  return Math.round((grey * alpha + 255 * (255 - alpha)) / 255);
}

function readU32BE(b: Uint8Array, at: number): number {
  return ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
}
