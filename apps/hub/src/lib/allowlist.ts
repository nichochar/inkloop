/**
 * Dropbox path allowlist: `/Supernote` and `/Inkloop` only.
 *
 * A Full-Dropbox token cannot be folder-scoped by Dropbox, so this is the guard
 * rail against our own bugs. Paths are normalised (NFC, '\\' -> '/', collapsed
 * slashes, no '.'/'..', no leading/trailing whitespace per segment) and compared
 * case-insensitively, as Dropbox does, before any I/O. The account root '/' is
 * never allowed, so nothing can ever list '/'.
 *
 * Writes go through the stricter `checkWrite`: new PDFs directly inside the
 * device folder, and anything under `/Inkloop/outbox/`. Nothing else under
 * `/Supernote` is ever written, and there is no move or delete code at all, so
 * a `.mark` can never be touched.
 */

export const DEFAULT_ALLOWLIST = ["/Supernote", "/Inkloop"] as const;
export const OUTBOX_DIR = "/Inkloop/outbox";

export class PathNotAllowed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathNotAllowed";
  }
}

function fold(s: string): string {
  return s.normalize("NFC").toLowerCase().normalize("NFC");
}

/** Normalise a Dropbox-style path to '/A/b/c'. Throws PathNotAllowed if malformed. */
export function normalizePath(path: unknown): string {
  if (typeof path !== "string") throw new PathNotAllowed(`path must be a string, got ${typeof path}`);
  const p = path.normalize("NFC").replace(/\\/g, "/");
  if (p.includes("\u0000")) throw new PathNotAllowed("path contains NUL");
  if (!p.startsWith("/")) throw new PathNotAllowed(`path must be absolute (start with '/'): ${JSON.stringify(path)}`);
  const parts = p.split("/").filter((seg) => seg !== "");
  for (const seg of parts) {
    if (seg === "." || seg === "..") throw new PathNotAllowed(`path traversal segment '${seg}' in ${JSON.stringify(path)}`);
    if (seg !== seg.trim()) throw new PathNotAllowed(`leading/trailing whitespace in segment ${JSON.stringify(seg)}`);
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

  /** Return the normalised path, or throw PathNotAllowed. */
  check(path: string): string {
    const n = normalizePath(path);
    if (!this.allows(n)) throw new PathNotAllowed(`path '${n}' is outside the allowlist ${JSON.stringify(this.roots)}`);
    return n;
  }
}

/**
 * Is `folder` acceptable as the device folder? It must sit strictly inside
 * `/Supernote` so a misconfiguration can never aim PDF uploads anywhere else.
 */
export function isDeviceFolder(folder: string): boolean {
  try {
    const k = pathKey(folder);
    return k.startsWith(fold("/Supernote") + "/");
  } catch {
    return false;
  }
}

/**
 * Write policy, stricter than the read allowlist. Returns the normalised path or
 * throws PathNotAllowed. Allowed:
 *   - `<deviceFolder>/<name>.pdf`  (direct child, `.pdf`; `deviceFolder` inside /Supernote)
 *   - `/Inkloop/outbox/**`
 */
export function checkWrite(path: string, deviceFolder: string, allowlist = new PathAllowlist()): string {
  const n = allowlist.check(path);
  const k = fold(n);
  if (within(k, fold("/Supernote"))) {
    if (!isDeviceFolder(deviceFolder)) throw new PathNotAllowed(`device folder ${deviceFolder} is not inside /Supernote`);
    if (fold(parentPath(n)) !== pathKey(deviceFolder) || !k.endsWith(".pdf")) {
      throw new PathNotAllowed(`only new PDFs directly in ${deviceFolder}/ may be written under /Supernote (${n})`);
    }
    return n;
  }
  if (k.startsWith(fold(OUTBOX_DIR) + "/")) return n;
  throw new PathNotAllowed(`writes are limited to ${deviceFolder}/ and ${OUTBOX_DIR}/ (${n})`);
}

/** Is `folder` the outbox or inside it? Sink folders must be, so overwrites stay in our own tree. */
export function isOutboxFolder(folder: string): boolean {
  try {
    const k = pathKey(folder);
    return within(k, fold(OUTBOX_DIR));
  } catch {
    return false;
  }
}

/** Is `folder` strictly inside /Inkloop (and outside the outbox)? The inbox must be. */
export function isInboxFolder(folder: string): boolean {
  try {
    const k = pathKey(folder);
    return k.startsWith(fold("/Inkloop") + "/") && !isOutboxFolder(folder);
  } catch {
    return false;
  }
}

/**
 * Move policy: the only move the hub makes is a file directly in the inbox
 * into `<inbox>/processed/...`. Returns both normalised paths or throws.
 */
export function checkMove(from: string, to: string, inboxFolder: string, allowlist = new PathAllowlist()): { from: string; to: string } {
  const f = allowlist.check(from);
  const t = allowlist.check(to);
  if (!isInboxFolder(inboxFolder)) throw new PathNotAllowed(`inbox folder ${inboxFolder} is not inside /Inkloop`);
  const inbox = pathKey(inboxFolder);
  if (fold(parentPath(f)) !== inbox) throw new PathNotAllowed(`only files directly in ${inboxFolder}/ may be moved (${f})`);
  if (!fold(t).startsWith(inbox + "/processed/")) throw new PathNotAllowed(`moves may only go into ${inboxFolder}/processed/ (${t})`);
  return { from: f, to: t };
}
