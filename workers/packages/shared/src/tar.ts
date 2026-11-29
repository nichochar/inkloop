/**
 * Minimal tar reader for the review bundle that `inkloop serve` /render returns
 * (Python tarfile, USTAR format; PAX `path` records are honoured too). Only
 * regular files are returned. Entry names are validated: relative, no '..',
 * no absolute paths — the bundle comes from our own Container, but it is still
 * treated as untrusted bytes.
 */

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

const dec = new TextDecoder();

function str(buf: Uint8Array, off: number, len: number): string {
  const slice = buf.subarray(off, off + len);
  const nul = slice.indexOf(0);
  return dec.decode(nul >= 0 ? slice.subarray(0, nul) : slice);
}

function octal(buf: Uint8Array, off: number, len: number): number {
  const s = str(buf, off, len).trim();
  return s ? parseInt(s, 8) : 0;
}

export function safeRelPath(name: string): string {
  const n = name.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!n || n.startsWith("/") || n.split("/").some((s) => s === ".." || s === "")) {
    throw new Error(`unsafe tar entry name: ${JSON.stringify(name)}`);
  }
  return n;
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = dec.decode(data);
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(" ", i);
    if (sp < 0) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!len) break;
    const rec = text.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

export function readTar(input: ArrayBuffer | Uint8Array): TarEntry[] {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  const entries: TarEntry[] = [];
  let off = 0;
  let paxPath: string | undefined;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = str(header, 0, 100);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const magic = str(header, 257, 6);
    const prefix = magic.startsWith("ustar") ? str(header, 345, 155) : "";
    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    if (dataStart + size > buf.length) throw new Error("truncated tar");
    if (type === "x") {
      paxPath = parsePax(data).path;
    } else if (type === "0" || type === "\0" || type === "7") {
      const full = paxPath ?? (prefix ? `${prefix}/${name}` : name);
      entries.push({ name: safeRelPath(full), data: data.slice() });
      paxPath = undefined;
    } else {
      paxPath = undefined; // directories, links, global headers: ignored
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** Tiny USTAR writer (tests and fakes only). */
export function writeTar(files: { name: string; data: Uint8Array | string }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const f of files) {
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const h = new Uint8Array(512);
    const put = (s: string, off: number, len: number) => h.set(enc.encode(s).subarray(0, len), off);
    put(f.name, 0, 100);
    put("0000644\0", 100, 8);
    put("0000000\0", 108, 8);
    put("0000000\0", 116, 8);
    put(data.length.toString(8).padStart(11, "0") + "\0", 124, 12);
    put("00000000000\0", 136, 12);
    put("        ", 148, 8);
    h[156] = 48;
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    chunks.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
