/**
 * Fetch-based Dropbox client. Every method runs the path allowlist (and, for
 * writes, the stricter write policy) before any credential or network use.
 * There is no move, delete, copy or sharing code at all.
 *
 * Auth: a PKCE-issued refresh token. Access tokens are cached
 * per isolate until shortly before they expire; a 401 forces one refresh.
 */
import { checkMove, checkWrite, isOutboxFolder, normalizePath, OUTBOX_DIR, parentPath, PathAllowlist, PathNotAllowed } from "../lib/allowlist.ts";

export type FetchFn = typeof fetch;

export interface DropboxCredentials {
  appKey: string;
  /** Issued through PKCE, so no app secret is sent with refreshes. */
  refreshToken: string;
}

export interface DbxEntry {
  tag: "file" | "folder" | "deleted";
  path: string;
  name: string;
  size?: number;
  rev?: string;
  contentHash?: string;
}

/** Cursors are opaque; the scope is kept next to them so every use re-checks the allowlist. */
export interface ScopedCursor {
  scope: string;
  recursive: boolean;
  cursor: string;
}

export class DropboxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly summary = "",
  ) {
    super(message);
    this.name = "DropboxError";
  }
}
/** The target already exists; uploads never overwrite. */
export class RemoteConflict extends DropboxError {}
/** The list_folder cursor is no longer valid: start over with a full listing. */
export class CursorReset extends DropboxError {}
export class NotFound extends DropboxError {}

const API = "https://api.dropboxapi.com";
const CONTENT = "https://content.dropboxapi.com";

/** Dropbox-API-Arg must be ASCII: everything else is escaped as \uXXXX. */
export function apiArgHeader(arg: unknown): string {
  return JSON.stringify(arg).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

const accessCache = new Map<string, { token: string; expiresAt: number }>();

export interface DropboxClientOptions {
  creds: DropboxCredentials;
  /** Folder PDFs may be written into (direct children only). */
  deviceFolder: string;
  /** Folder whose direct children may be moved into its `processed/` subfolder. */
  inboxFolder: string;
  fetch: FetchFn;
  now: () => number;
  allowlist?: PathAllowlist;
}

export class DropboxClient {
  readonly allowlist: PathAllowlist;
  private readonly creds: DropboxCredentials;
  private readonly deviceFolder: string;
  private readonly inboxFolder: string;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly cacheKey: string;

  constructor(opts: DropboxClientOptions) {
    this.creds = opts.creds;
    this.deviceFolder = opts.deviceFolder;
    this.inboxFolder = opts.inboxFolder;
    this.fetchFn = opts.fetch;
    this.now = opts.now;
    this.allowlist = opts.allowlist ?? new PathAllowlist();
    this.cacheKey = `${opts.creds.appKey}\n${opts.creds.refreshToken}`;
  }

  toString(): string {
    return "DropboxClient(<redacted>)";
  }

  private async accessToken(force = false): Promise<string> {
    const cached = accessCache.get(this.cacheKey);
    if (!force && cached && cached.expiresAt - 60_000 > this.now()) return cached.token;
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.creds.refreshToken,
      client_id: this.creds.appKey,
    });
    const res = await this.fetchFn(`${API}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!res.ok) {
      // The body is never echoed: it could carry token material.
      await res.body?.cancel();
      throw new DropboxError(`token refresh failed (HTTP ${res.status})`, res.status);
    }
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new DropboxError("token refresh returned no access_token", res.status);
    accessCache.set(this.cacheKey, { token: body.access_token, expiresAt: this.now() + (body.expires_in ?? 14400) * 1000 });
    return body.access_token;
  }

  private async call(url: string, init: (token: string) => RequestInit): Promise<Response> {
    let res = await this.fetchFn(url, init(await this.accessToken()));
    if (res.status === 401) {
      await res.body?.cancel();
      res = await this.fetchFn(url, init(await this.accessToken(true)));
    }
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      throw new DropboxError(`Dropbox ${new URL(url).pathname} HTTP ${res.status}`, res.status);
    }
    return res;
  }

  private async errorFrom(res: Response, what: string): Promise<DropboxError> {
    let summary = "";
    try {
      summary = ((await res.json()) as { error_summary?: string }).error_summary ?? "";
    } catch {
      // Not JSON: the status code is all there is.
    }
    const msg = `Dropbox ${what} failed (HTTP ${res.status}${summary ? `: ${summary}` : ""})`;
    if (res.status === 409 && /conflict/.test(summary)) return new RemoteConflict(msg, res.status, summary);
    if (res.status === 409 && /^reset/.test(summary)) return new CursorReset(msg, res.status, summary);
    if (res.status === 409 && /not_found/.test(summary)) return new NotFound(msg, res.status, summary);
    return new DropboxError(msg, res.status, summary);
  }

  private async rpc<T>(endpoint: string, arg: unknown): Promise<T> {
    const res = await this.call(`${API}/2/${endpoint}`, (token) => ({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(arg),
    }));
    if (!res.ok) throw await this.errorFrom(res, endpoint);
    return (await res.json()) as T;
  }

  private toEntry(md: Record<string, unknown>): DbxEntry | null {
    const path = md.path_display ?? md.path_lower;
    // Defence in depth: entries outside the allowlist are never surfaced.
    if (typeof path !== "string" || !this.allowlist.allows(path)) return null;
    const norm = normalizePath(path);
    const tag = md[".tag"];
    if (tag !== "file" && tag !== "folder" && tag !== "deleted") return null;
    return {
      tag,
      path: norm,
      name: typeof md.name === "string" ? md.name : norm.slice(norm.lastIndexOf("/") + 1),
      size: typeof md.size === "number" ? md.size : undefined,
      rev: typeof md.rev === "string" ? md.rev : undefined,
      contentHash: typeof md.content_hash === "string" ? md.content_hash : undefined,
    };
  }

  private entries(list: Record<string, unknown>[]): DbxEntry[] {
    return list.map((e) => this.toEntry(e)).filter((e): e is DbxEntry => e !== null);
  }

  /** Full listing (all pages) plus a cursor for later changes. */
  async listFolder(path: string, recursive: boolean): Promise<{ entries: DbxEntry[]; cursor: ScopedCursor }> {
    const scope = this.allowlist.check(path);
    type Page = { entries: Record<string, unknown>[]; cursor: string; has_more: boolean };
    let r = await this.rpc<Page>("files/list_folder", { path: scope, recursive });
    const entries = this.entries(r.entries);
    while (r.has_more) {
      r = await this.rpc<Page>("files/list_folder/continue", { cursor: r.cursor });
      entries.push(...this.entries(r.entries));
    }
    return { entries, cursor: { scope, recursive, cursor: r.cursor } };
  }

  /** One page of changes since the cursor. */
  async listFolderContinue(c: ScopedCursor): Promise<{ entries: DbxEntry[]; cursor: ScopedCursor; hasMore: boolean }> {
    const scope = this.allowlist.check(c.scope);
    const r = await this.rpc<{ entries: Record<string, unknown>[]; cursor: string; has_more: boolean }>(
      "files/list_folder/continue",
      { cursor: c.cursor },
    );
    return { entries: this.entries(r.entries), cursor: { scope, recursive: c.recursive, cursor: r.cursor }, hasMore: r.has_more };
  }

  async getMetadata(path: string): Promise<DbxEntry | null> {
    const n = this.allowlist.check(path);
    try {
      return this.toEntry(await this.rpc<Record<string, unknown>>("files/get_metadata", { path: n }));
    } catch (e) {
      if (e instanceof NotFound) return null;
      throw e;
    }
  }

  async download(path: string, maxBytes: number): Promise<Uint8Array> {
    const n = this.allowlist.check(path);
    const res = await this.call(`${CONTENT}/2/files/download`, (token) => ({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "dropbox-api-arg": apiArgHeader({ path: n }) },
    }));
    if (!res.ok) throw await this.errorFrom(res, "files/download");
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > maxBytes) {
      await res.body?.cancel();
      throw new DropboxError(`${n} is larger than ${maxBytes} bytes`, 413);
    }
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.byteLength > maxBytes) throw new DropboxError(`${n} is larger than ${maxBytes} bytes`, 413);
    return data;
  }

  /**
   * Upload. By default mode=add, autorename=false, strict_conflict=true: never
   * overwrites. `overwrite` is honoured only inside /Inkloop/outbox, which is
   * the hub's own tree. Dropbox creates missing parent folders itself.
   */
  async upload(path: string, data: Uint8Array, opts: { overwrite?: boolean } = {}): Promise<DbxEntry | null> {
    const n = checkWrite(path, this.deviceFolder, this.allowlist); // before any network use
    if (opts.overwrite && !isOutboxFolder(parentPath(n))) throw new PathNotAllowed(`overwrite is only allowed under ${OUTBOX_DIR}/ (${n})`);
    const mode = opts.overwrite ? "overwrite" : "add";
    const res = await this.call(`${CONTENT}/2/files/upload`, (token) => ({
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "dropbox-api-arg": apiArgHeader({ path: n, mode, autorename: false, mute: true, strict_conflict: !opts.overwrite }),
      },
      body: data,
    }));
    if (!res.ok) {
      const err = await this.errorFrom(res, "files/upload");
      if (err instanceof RemoteConflict) throw new RemoteConflict(`refusing to overwrite existing ${n}`, err.status, err.summary);
      throw err;
    }
    return this.toEntry({ ".tag": "file", ...((await res.json()) as object) });
  }

  /** Move an inbox file into `<inbox>/processed/...` (the only move policy), renaming on collision. */
  async moveToProcessed(from: string, to: string): Promise<DbxEntry | null> {
    const p = checkMove(from, to, this.inboxFolder, this.allowlist);
    const r = await this.rpc<{ metadata: Record<string, unknown> }>("files/move_v2", {
      from_path: p.from,
      to_path: p.to,
      autorename: true,
      allow_ownership_transfer: false,
    });
    return this.toEntry(r.metadata);
  }
}

/**
 * Changes in `folder` since a cursor (JSON of ScopedCursor). No cursor, a
 * cursor for another folder, or a reset cursor: a full listing instead. A
 * folder that does not exist yet has no entries and no cursor.
 */
export async function listChanges(
  c: DropboxClient,
  folder: string,
  recursive: boolean,
  cursorJson: string | null,
): Promise<{ entries: DbxEntry[]; cursor: string | null }> {
  let cursor: ScopedCursor | null = cursorJson ? (JSON.parse(cursorJson) as ScopedCursor) : null;
  if (cursor && (cursor.scope.toLowerCase() !== folder.toLowerCase() || cursor.recursive !== recursive)) cursor = null;
  const full = async () => {
    try {
      const r = await c.listFolder(folder, recursive);
      return { entries: r.entries, cursor: JSON.stringify(r.cursor) };
    } catch (e) {
      if (e instanceof NotFound) return { entries: [], cursor: null };
      throw e;
    }
  };
  if (!cursor) return full();
  const entries: DbxEntry[] = [];
  for (;;) {
    let page;
    try {
      page = await c.listFolderContinue(cursor);
    } catch (e) {
      // Callers dedupe, so the rescan is harmless.
      if (e instanceof CursorReset) return full();
      throw e;
    }
    entries.push(...page.entries);
    cursor = page.cursor;
    if (!page.hasMore) return { entries, cursor: JSON.stringify(cursor) };
  }
}
