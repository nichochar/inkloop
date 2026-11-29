import { inkByteForGrey } from "./inkpage.ts";

/**
 * RATTA_RLE, the bitmap encoding of Supernote X-series layers. Port of
 * `RattaRleDecoder` / `RattaRleX2Decoder` from supernotelib 0.7.3 (Apache-2.0,
 * https://github.com/jya-dev/supernote-tool), see NOTICE.
 *
 * The stream is a sequence of (colour code, length byte) pairs:
 * - length `0xFF`: a run of 0x4000 pixels.
 * - length with bit 7 set: held; if the next pair has the same colour the two
 *   combine into `1 + next + ((held & 0x7F) + 1) << 7`, otherwise the held run is
 *   `((held & 0x7F) + 1) << 7` and the next pair is read on its own.
 * - otherwise: a run of `length + 1`.
 * A run still held at the end of the stream is shortened to the largest
 * `((held & 0x7F) + 1) << i` that fits the remaining pixels.
 *
 * supernotelib also has a 0x400 variant of the 0xFF run for an all-blank
 * `style_white` background layer. Backgrounds are never decoded here (they are
 * the device template, not ink), so that form cannot occur.
 */

/** Value in a colour table meaning "transparent: leave the pixel below as it is". */
export const TRANSPARENT = -1;

const SPECIAL_LENGTH_MARKER = 0xff;
const SPECIAL_LENGTH = 0x4000;

/** Colour codes as written by the device. */
export const ColorCode = {
  black: 0x61,
  background: 0x62,
  darkGray: 0x63,
  gray: 0x64,
  white: 0x65,
  markerBlack: 0x66,
  markerDarkGray: 0x67,
  markerGray: 0x68,
  /** X2-series (and N5 Manta) codes, used by files with signature >= SN_FILE_VER_20230015. */
  darkGrayX2: 0x9d,
  grayX2: 0xc9,
  markerDarkGrayX2: 0x9e,
  markerGrayX2: 0xca,
} as const;

/** supernotelib's default grayscale palette. */
const GREY = { black: 0x00, darkGray: 0x9d, gray: 0xc9, white: 0xfe, darkGrayCompat: 0x30, grayCompat: 0x50 } as const;

/**
 * Maps every colour code to an ink byte (see InkPage) or TRANSPARENT.
 *
 * `x2` selects the X2 table, where 0x63/0x64 are the old greys rendered with
 * the darker "compat" levels and any code outside the table is itself the grey
 * level (supernotelib's RattaRleX2Decoder). supernotelib's X1 decoder fails on
 * unknown codes; this treats them as grey levels too, so one odd byte does not
 * cost the whole page.
 */
export function colorTable(x2: boolean): Int16Array {
  const t = new Int16Array(256);
  for (let c = 0; c < 256; c++) t[c] = c === 0xff ? TRANSPARENT : inkByteForGrey(c, false);
  t[ColorCode.black] = inkByteForGrey(GREY.black, false);
  t[ColorCode.background] = TRANSPARENT;
  t[ColorCode.white] = inkByteForGrey(GREY.white, false);
  t[ColorCode.markerBlack] = inkByteForGrey(GREY.black, true);
  if (x2) {
    t[ColorCode.darkGrayX2] = inkByteForGrey(GREY.darkGray, false);
    t[ColorCode.grayX2] = inkByteForGrey(GREY.gray, false);
    t[ColorCode.markerDarkGrayX2] = inkByteForGrey(GREY.darkGray, true);
    t[ColorCode.markerGrayX2] = inkByteForGrey(GREY.gray, true);
    t[ColorCode.darkGray] = inkByteForGrey(GREY.darkGrayCompat, false);
    t[ColorCode.gray] = inkByteForGrey(GREY.grayCompat, false);
  } else {
    t[ColorCode.darkGray] = inkByteForGrey(GREY.darkGray, false);
    t[ColorCode.gray] = inkByteForGrey(GREY.gray, false);
    t[ColorCode.markerDarkGray] = inkByteForGrey(GREY.darkGray, true);
    t[ColorCode.markerGray] = inkByteForGrey(GREY.gray, true);
  }
  return t;
}

export class RleError extends Error {
  override name = "RleError";
}

/**
 * Decode one layer and paint it over `out` (length = pixel count): transparent
 * pixels keep what is already there, every other pixel is overwritten. Calling
 * this bottom layer first gives the same result as supernotelib's flatten.
 *
 * Throws RleError when the stream does not decode to exactly `out.length`
 * pixels. Work is bounded by the input length and writes never pass the end.
 */
export function decodeRattaRle(data: Uint8Array, table: Int16Array, out: Uint8Array): void {
  const total = out.length;
  let pos = 0;
  let heldColor = -1;
  let heldLength = 0;

  const emit = (color: number, length: number): void => {
    const end = pos + length;
    if (end > total) throw new RleError(`run overflows the bitmap (${end} > ${total} pixels)`);
    const v = table[color]!;
    if (v !== TRANSPARENT) out.fill(v, pos, end);
    pos = end;
  };

  const n = data.length - 1;
  for (let i = 0; i < n; i += 2) {
    const color = data[i]!;
    const length = data[i + 1]!;
    if (heldColor >= 0) {
      const prevColor = heldColor;
      const prevLength = heldLength;
      heldColor = -1;
      if (color === prevColor) {
        emit(color, 1 + length + (((prevLength & 0x7f) + 1) << 7));
        continue;
      }
      emit(prevColor, ((prevLength & 0x7f) + 1) << 7);
    }
    if (length === SPECIAL_LENGTH_MARKER) {
      emit(color, SPECIAL_LENGTH);
    } else if ((length & 0x80) !== 0) {
      heldColor = color;
      heldLength = length;
    } else {
      emit(color, length + 1);
    }
  }
  if (heldColor >= 0) {
    const gap = total - pos;
    for (let i = 7; i >= 0; i--) {
      const l = ((heldLength & 0x7f) + 1) << i;
      if (l <= gap) {
        emit(heldColor, l);
        break;
      }
    }
  }
  if (pos !== total) throw new RleError(`bitmap decodes to ${pos} pixels, expected ${total}`);
}
