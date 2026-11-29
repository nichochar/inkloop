/**
 * Image size sniffing for inlined images. Typst decodes an image to RGBA in
 * full and keeps it for the document's lifetime (about 12 bytes per pixel at
 * peak), so a small file declaring a huge canvas would take the Worker past its
 * memory limit before any fallback could run. Sizes are read from the header
 * only; the format is taken from the bytes, never from the declared MIME type.
 */

export interface ImageInfo {
  /** File extension Typst recognises the format by. */
  ext: "png" | "jpg" | "gif" | "webp";
  width: number;
  height: number;
}

const u16be = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const u16le = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u24le = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16);
const u32be = (b: Uint8Array, o: number) => ((b[o]! << 24) >>> 0) + ((b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!);
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

/** Format and pixel size, or undefined for anything unknown, truncated or not a raster image (SVG included). */
export function imageInfo(b: Uint8Array): ImageInfo | undefined {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && ascii(b, 12, 4) === "IHDR") {
    return sized("png", u32be(b, 16), u32be(b, 20));
  }
  if (b.length >= 10 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) {
    return sized("gif", u16le(b, 6), u16le(b, 8));
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return webp(b);
  return undefined;
}

function sized(ext: ImageInfo["ext"], width: number, height: number): ImageInfo | undefined {
  return width > 0 && height > 0 ? { ext, width, height } : undefined;
}

/** Walks the marker segments to the first start-of-frame. */
function jpeg(b: Uint8Array): ImageInfo | undefined {
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return undefined;
    const marker = b[o + 1]!;
    if (marker === 0xff) {
      o++;
      continue;
    }
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      o += 2;
      continue;
    }
    const len = u16be(b, o + 2);
    if (len < 2) return undefined;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) return o + 9 <= b.length ? sized("jpg", u16be(b, o + 7), u16be(b, o + 5)) : undefined;
    o += 2 + len;
  }
  return undefined;
}

function webp(b: Uint8Array): ImageInfo | undefined {
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8X") return sized("webp", u24le(b, 24) + 1, u24le(b, 27) + 1);
  if (chunk === "VP8L") {
    if (b[20] !== 0x2f) return undefined;
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    return sized("webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8 ") {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
    return sized("webp", u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  }
  return undefined;
}
