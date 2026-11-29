/**
 * Dropbox path allowlist, ported from host/inkloop/dropbox_io.py.
 *
 * A Full-Dropbox token cannot be folder-scoped by Dropbox, so this check is the
 * guard rail against *our own* bugs (it does not stop someone holding the token).
 * Paths are normalized (NFC, '\\' -> '/', collapsed slashes, no '.'/'..', no
 * leading/trailing whitespace per segment) and compared case-insensitively, as
 * Dropbox does, before any I/O happens. The account root '/' is never allowed,
 * so nothing can ever list '/'.
 *
 * On top of the read allowlist there is a stricter *write policy*
 * (`checkWrite`): new PDFs only into /Supernote/Document/Plans/ (mode add),
 * plus /Inkloop/sources/ and /Inkloop/outbox/. Nothing else under /Supernote is
 * ever written, moved, or deleted — there is no move/delete code at all.
 */

export const DEFAULT_ALLOWLIST = ["/Supernote", "/Inkloop"] as const;

/** Where new plan PDFs land (the only writable place under /Supernote). */
export const PLANS_DIR = "/Supernote/Document/Plans";
export const SOURCES_DIR = "/Inkloop/sources";
export const OUTBOX_DIR = "/Inkloop/outbox";
/** Recursive cursor scope for .mark detection (read-only). */
export const WATCH_PATH = "/Supernote/Document";

export class PathNotAllowed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathNotAllowed";
  }
}

/** Python's str.casefold() has no JS equivalent; NFC + toLowerCase is the closest. */
function fold(s: string): string {
  return s.normalize("NFC").toLowerCase().normalize("NFC");
}

/** Normalize a Dropbox-style path to '/A/b/c'. Throws PathNotAllowed if malformed. */
export function normalizePath(path: unknown): string {
  if (typeof path !== "string") {
    throw new PathNotAllowed(`path must be a string, got ${typeof path}`);
  }
  const p = path.normalize("NFC").replace(/\\/g, "/");
  if (p.includes("\u0000")) throw new PathNotAllowed("path contains NUL");
  if (!p.startsWith("/")) {
    throw new PathNotAllowed(`path must be absolute (start with '/'): ${JSON.stringify(path)}`);
  }
  const parts = p.split("/").filter((seg) => seg !== "");
  for (const seg of parts) {
    if (seg === "." || seg === "..") {
      throw new PathNotAllowed(`path traversal segment '${seg}' in ${JSON.stringify(path)}`);
    }
    if (seg !== seg.trim()) {
      throw new PathNotAllowed(`leading/trailing whitespace in segment ${JSON.stringify(seg)}`);
    }
  }
  return "/" + parts.join("/");
}

/** Case-insensitive comparison key (Dropbox paths are case-insensitive). */
export function pathKey(path: string): string {
  return fold(normalizePath(path));
}

export function joinPath(...parts: string[]): string {
  return normalizePath("/" + parts.filter(Boolean).map((p) => p.replace(/^\/+|\/+$/g, "")).join("/"));
}

export function parentPath(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

export function basename(path: string): string {
  const p = normalizePath(path);
  return p.slice(p.lastIndexOf("/") + 1);
}

/** Is `key` equal to, or inside, `rootKey`? (both already folded) */
function within(key: string, rootKey: string): boolean {
  return key === rootKey || key.startsWith(rootKey + "/");
}

/** Allow a path iff it equals, or is inside, one of the roots. '/' is never allowed. */
export class PathAllowlist {
  readonly roots: readonly string[];
  private readonly keys: readonly string[];

  constructor(roots: Iterable<string> = DEFAULT_ALLOWLIST) {
    const norm: string[] = [];
    for (const r of roots) {
      const n = normalizePath(r);
      if (n === "/") throw new Error("the account root '/' cannot be allowlisted");
      norm.push(n);
    }
    if (norm.length === 0) throw new Error("allowlist must contain at least one root");
    this.roots = Object.freeze(norm);
    this.keys = Object.freeze(norm.map(fold));
  }

  allows(path: string): boolean {
    let k: string;
    try {
      k = pathKey(path);
    } catch {
      return false;
    }
    return this.keys.some((r) => within(k, r));
  }

  /** Return the normalized path, or throw PathNotAllowed. */
  check(path: string): string {
    const n = normalizePath(path);
    if (!this.allows(n)) {
      throw new PathNotAllowed(`path '${n}' is outside the allowlist ${JSON.stringify(this.roots)}`);
    }
    return n;
  }
}

export interface WriteOptions {
  /** Shadow mode: nothing at all is written under /Supernote. */
  shadow: boolean;
}

/**
 * Write policy, stricter than the read allowlist. Returns the normalized path or
 * throws PathNotAllowed. Allowed:
 *   - /Supernote/Document/Plans/<name>.pdf  (direct child, .pdf, never in shadow mode)
 *   - /Inkloop/sources/**                    (plan markdown archive)
 *   - /Inkloop/outbox/**                     (review dirs)
 */
export function checkWrite(path: string, opts: WriteOptions, allowlist = new PathAllowlist()): string {
  const n = allowlist.check(path);
  const k = fold(n);
  const plans = fold(PLANS_DIR);
  if (within(k, fold("/Supernote"))) {
    if (opts.shadow) {
      throw new PathNotAllowed(`shadow mode: refusing to write under /Supernote (${n})`);
    }
    if (fold(parentPath(n)) !== plans || !k.endsWith(".pdf")) {
      throw new PathNotAllowed(`only new PDFs directly in ${PLANS_DIR}/ may be written under /Supernote (${n})`);
    }
    return n;
  }
  for (const root of [SOURCES_DIR, OUTBOX_DIR]) {
    const rk = fold(root);
    if (k.startsWith(rk + "/")) return n;
  }
  throw new PathNotAllowed(`writes are limited to ${PLANS_DIR}/, ${SOURCES_DIR}/ and ${OUTBOX_DIR}/ (${n})`);
}

/**
 * Folders we may create with create_folder_v2: only inside /Inkloop (the write
 * roots and their ancestors below /Inkloop). Never anything under /Supernote
 * (Dropbox's upload creates missing parents itself; the Plans folder already
 * exists on the device), never '/'.
 */
export function canCreateFolder(path: string, allowlist = new PathAllowlist()): boolean {
  if (!allowlist.allows(path)) return false;
  const k = pathKey(path);
  return within(k, fold("/Inkloop"));
}
