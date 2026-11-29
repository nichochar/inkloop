/**
 * Fetch-based Dropbox client for inkloop-sync (the ONLY Dropbox client in the
 * system). Every method runs the path allowlist — and for writes the stricter
 * write policy — before any credential or network use. There is no move,
 * delete, copy or sharing code at all.
 *
 * Auth: PKCE-issued refresh token. Access tokens are refreshed with
 * grant_type=refresh_token + client_id (client_secret only if configured) and
 * cached in memory until shortly before they expire.
 */
import {
  canCreateFolder,
  checkWrite,
  normalizePath,
  parentPath,
  PathAllowlist,
  PathNotAllowed,
} from "@inkloop/shared";

export type FetchFn = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;

export interface DropboxCredentials {
  appKey: string;
  refreshToken: string;
  /** Only needed if the refresh token was NOT issued via PKCE. */
  appSecret?: string;
}

export interface DbxEntry {
  tag: "file" | "folder" | "deleted";
  path: string; // path_display, normalized
  pathLower: string;
  name: string;
  size?: number;
  rev?: string;
  contentHash?: string;
  serverModified?: string;
}

/** Dropbox cursors are opaque; we keep the scope next to them so every use re-checks the allowlist. */
export interface ScopedCursor {
  scope: string;
  recursive: boolean;
  cursor: string;
}

export class DropboxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly summary: string = "",
  ) {
    super(message);
    this.name = "DropboxError";
  }
}
export class CredentialsNotConfigured extends Error {
  constructor(message = "Dropbox credentials not configured (DROPBOX_APP_KEY / DROPBOX_REFRESH_TOKEN secrets on inkloop-sync)") {
    super(message);
    this.name = "CredentialsNotConfigured";
  }
}
/** Upload refused because the target already exists (we never overwrite). */
export class RemoteConflict extends DropboxError {}
/** list_folder/continue said the cursor is no longer valid: get a new one and full-scan. */
export class CursorReset extends DropboxError {}
export class NotFound extends DropboxError {}

const API = "https://api.dropboxapi.com";
const CONTENT = "https://content.dropboxapi.com";

/** Dropbox-API-Arg must be ASCII: escape everything else as \uXXXX. */
export function apiArgHeader(arg: unknown): string {
  return JSON.stringify(arg).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

export interface DropboxClientOptions {
  creds: DropboxCredentials | null | undefined;
  fetch?: FetchFn;
  allowlist?: PathAllowlist;
  /** Shadow mode: the write policy refuses everything under /Supernote. */
  shadow: boolean;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export class DropboxClient {
  readonly allowlist: PathAllowlist;
  readonly shadow: boolean;
  private readonly creds: DropboxCredentials | null;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private access: { token: string; expiresAt: number } | null = null;
  private knownFolders = new Set<string>();

  constructor(opts: DropboxClientOptions) {
    this.creds = opts.creds && opts.creds.appKey && opts.creds.refreshToken ? opts.creds : null;
    this.fetchFn = opts.fetch ?? ((i, init) => fetch(i, init));
    this.allowlist = opts.allowlist ?? new PathAllowlist();
    this.shadow = opts.shadow;
    this.now = opts.now ?? Date.now;
  }

  toString(): string {
    return `DropboxClient(app_key=${this.creds ? this.creds.appKey.slice(0, 4) + "…" : "none"}, refresh_token=<redacted>)`;
  }

  // ---------------------------------------------------------------- auth

  private async accessToken(force = false): Promise<string> {
    if (!this.creds) throw new CredentialsNotConfigured();
    if (!force && this.access && this.access.expiresAt - 60_000 > this.now()) return this.access.token;
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.creds.refreshToken,
      client_id: this.creds.appKey,
    });
    if (this.creds.appSecret) form.set("client_secret", this.creds.appSecret);
    const res = await this.fetchFn(`${API}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!res.ok) {
      // Never echo the response body: it could contain token material.
      throw new DropboxError(`token refresh failed (HTTP ${res.status})`, res.status);
    }
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new DropboxError("token refresh returned no access_token", res.status);
    this.access = { token: body.access_token, expiresAt: this.now() + (body.expires_in ?? 14400) * 1000 };
    return this.access.token;
  }

  private async call(url: string, init: (token: string) => RequestInit): Promise<Response> {
    let res = await this.fetchFn(url, init(await this.accessToken()));
    if (res.status === 401) {
      res = await this.fetchFn(url, init(await this.accessToken(true)));
    }
    if (res.status === 429 || res.status >= 500) {
      throw new DropboxError(`Dropbox ${new URL(url).pathname} HTTP ${res.status}`, res.status);
    }
    return res;
  }

  private async errorFrom(res: Response, what: string): Promise<DropboxError> {
    let summary = "";
    try {
      const j = (await res.json()) as { error_summary?: string };
      summary = j.error_summary ?? "";
    } catch {
      /* not JSON */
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

  // ------------------------------------------------------------- entries

  private toEntry(md: Record<string, any>): DbxEntry | null {
    const path = md.path_display ?? md.path_lower;
    // Defense in depth: never surface entries outside the allowlist.
    if (typeof path !== "string" || !this.allowlist.allows(path)) return null;
    const norm = normalizePath(path);
    const tag = md[".tag"];
    if (tag !== "file" && tag !== "folder" && tag !== "deleted") return null;
    return {
      tag,
      path: norm,
      pathLower: norm.toLowerCase(),
      name: md.name ?? norm.slice(norm.lastIndexOf("/") + 1),
      size: md.size,
      rev: md.rev,
      contentHash: md.content_hash,
      serverModified: md.server_modified,
    };
  }

  // --------------------------------------------------------------- reads

  async getLatestCursor(path: string, recursive = true): Promise<ScopedCursor> {
    const scope = this.allowlist.check(path); // '/' can never pass
    const r = await this.rpc<{ cursor: string }>("files/list_folder/get_latest_cursor", {
      path: scope,
      recursive,
      include_deleted: true,
    });
    return { scope, recursive, cursor: r.cursor };
  }

  /** Full listing (all pages). */
  async listFolder(path: string, recursive = false): Promise<{ entries: DbxEntry[]; cursor: ScopedCursor }> {
    const scope = this.allowlist.check(path);
    let r = await this.rpc<{ entries: any[]; cursor: string; has_more: boolean }>("files/list_folder", {
      path: scope,
      recursive,
    });
    const entries = r.entries.map((e) => this.toEntry(e)).filter((e): e is DbxEntry => !!e);
    while (r.has_more) {
      r = await this.rpc("files/list_folder/continue", { cursor: r.cursor });
      entries.push(...r.entries.map((e) => this.toEntry(e)).filter((e): e is DbxEntry => !!e));
    }
    return { entries, cursor: { scope, recursive, cursor: r.cursor } };
  }

  /** One page of changes; the caller persists the returned cursor after every page. */
  async listFolderContinue(c: ScopedCursor): Promise<{ entries: DbxEntry[]; cursor: ScopedCursor; hasMore: boolean }> {
    const scope = this.allowlist.check(c.scope);
    const r = await this.rpc<{ entries: any[]; cursor: string; has_more: boolean }>("files/list_folder/continue", {
      cursor: c.cursor,
    });
    return {
      entries: r.entries.map((e) => this.toEntry(e)).filter((e): e is DbxEntry => !!e),
      cursor: { scope, recursive: c.recursive, cursor: r.cursor },
      hasMore: r.has_more,
    };
  }

  async download(path: string): Promise<{ data: Uint8Array; entry: DbxEntry | null }> {
    const n = this.allowlist.check(path);
    const res = await this.call(`${CONTENT}/2/files/download`, (token) => ({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "dropbox-api-arg": apiArgHeader({ path: n }) },
    }));
    if (!res.ok) throw await this.errorFrom(res, "files/download");
    const meta = res.headers.get("dropbox-api-result");
    let entry: DbxEntry | null = null;
    if (meta) {
      try {
        entry = this.toEntry({ ".tag": "file", ...JSON.parse(meta) });
      } catch {
        /* ignore */
      }
    }
    return { data: new Uint8Array(await res.arrayBuffer()), entry };
  }

  // -------------------------------------------------------------- writes

  /** create_folder_v2; "already exists as a folder" counts as success. Only inside /Inkloop. */
  async createFolder(path: string): Promise<void> {
    const n = this.allowlist.check(path);
    if (!canCreateFolder(n, this.allowlist)) throw new PathNotAllowed(`refusing to create folder ${n}`);
    const key = n.toLowerCase();
    if (this.knownFolders.has(key)) return;
    const res = await this.call(`${API}/2/files/create_folder_v2`, (token) => ({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ path: n, autorename: false }),
    }));
    if (!res.ok) {
      const err = await this.errorFrom(res, "files/create_folder_v2");
      if (!(err instanceof RemoteConflict)) throw err;
      if (!/conflict\/folder/.test(err.summary)) {
        throw new DropboxError(`cannot create folder ${n}: a file is in the way`, err.status, err.summary);
      }
    }
    this.knownFolders.add(key);
  }

  /** Create missing ancestors that lie inside /Inkloop (never '/', never under /Supernote). */
  async ensureParents(path: string): Promise<void> {
    const ancestors: string[] = [];
    let p = parentPath(path);
    while (p !== "/") {
      ancestors.push(p);
      p = parentPath(p);
    }
    for (const folder of ancestors.reverse()) {
      if (canCreateFolder(folder, this.allowlist)) await this.createFolder(folder);
    }
  }

  /** Upload with mode=add, autorename=false, strict_conflict=true: never overwrites. */
  async upload(path: string, data: Uint8Array | string): Promise<DbxEntry | null> {
    const n = checkWrite(path, { shadow: this.shadow }, this.allowlist); // before any network use
    await this.ensureParents(n);
    const body = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const res = await this.call(`${CONTENT}/2/files/upload`, (token) => ({
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "dropbox-api-arg": apiArgHeader({ path: n, mode: "add", autorename: false, mute: true, strict_conflict: true }),
      },
      body,
    }));
    if (!res.ok) {
      const err = await this.errorFrom(res, "files/upload");
      if (err instanceof RemoteConflict) throw new RemoteConflict(`refusing to overwrite existing ${n}`, err.status, err.summary);
      throw err;
    }
    return this.toEntry({ ".tag": "file", ...((await res.json()) as object) });
  }
}

/** Verify a Dropbox webhook POST (re-exported for the sync entrypoint). */
export { verifyDropboxSignature } from "@inkloop/shared";
