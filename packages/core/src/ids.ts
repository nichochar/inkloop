const HEX = "0123456789abcdef";

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += HEX[x >> 4]! + HEX[x & 15]!;
  return s;
}

export const newItemId = (): string => `itm_${randomHex(10)}`;
export const newReviewId = (): string => `rev_${randomHex(10)}`;
export const newTokenId = (): string => `tok_${randomHex(6)}`;
export const newDeliveryId = (): string => `dlv_${randomHex(8)}`;

/** Six hex chars. Printed on every page and embedded in the device file name. */
export const newDocId = (): string => randomHex(3);
export const DOC_ID_RE = /^[0-9a-f]{6}$/;

const FILENAME_RE = /^(.*) \[([0-9a-f]{6})\]\.pdf$/;

/** Characters that are unsafe in Dropbox paths or awkward on the device are replaced. */
export function sanitizeTitle(title: string, maxLen = 80): string {
  const clean = title
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[\\/:*?"<>|\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  const cut = clean.length > maxLen ? clean.slice(0, maxLen).trim() : clean;
  return cut || "Untitled";
}

/** `<Title> [<docid>].pdf` */
export function deviceFilename(title: string, docId: string): string {
  return `${sanitizeTitle(title)} [${docId}].pdf`;
}

/** Accepts a PDF name or its `.mark` sidecar name. Returns null when it is not an inkloop file. */
export function parseDeviceFilename(name: string): { title: string; docId: string } | null {
  const base = name.endsWith(".pdf.mark") ? name.slice(0, -".mark".length) : name;
  const m = FILENAME_RE.exec(base);
  if (!m) return null;
  return { title: m[1]!, docId: m[2]! };
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  let s = "";
  for (const x of new Uint8Array(digest)) s += HEX[x >> 4]! + HEX[x & 15]!;
  return s;
}
