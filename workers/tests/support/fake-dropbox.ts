/**
 * In-memory fake of the Dropbox HTTP API, injected as `fetch` into the real
 * DropboxClient. Never talks to the network. Implements just what inkloop-sync
 * uses: oauth2/token (refresh), list_folder(+continue, get_latest_cursor),
 * download, upload (mode add / strict conflict), create_folder_v2.
 *
 * Every request is recorded in `calls`, so tests can assert e.g. that shadow
 * mode never uploads anything under /Supernote, or that nothing lists '/'.
 */

export interface FakeCall {
  endpoint: string;
  path?: string;
  mode?: string;
}

interface Node {
  display: string;
  folder: boolean;
  data?: Uint8Array;
  rev?: string;
}

const enc = new TextEncoder();

function b64(s: string): string {
  return btoa(s);
}
function unb64(s: string): string {
  return atob(s);
}

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}
function err409(summary: string): Response {
  return jsonRes({ error_summary: summary, error: { ".tag": summary.split("/")[0] } }, 409);
}

export class FakeDropbox {
  readonly appKey: string;
  readonly refreshToken: string;
  nodes = new Map<string, Node>(); // key: lowercased path
  log: { seq: number; key: string }[] = [];
  seq = 0;
  revCounter = 0;
  calls: FakeCall[] = [];
  tokenRequests: URLSearchParams[] = [];
  validTokens = new Set<string>();
  pageSize = 1000;
  /** Next list_folder/continue answers 409 reset. */
  resetNextContinue = false;

  constructor(opts: { appKey?: string; refreshToken?: string } = {}) {
    this.appKey = opts.appKey ?? "test-app-key";
    this.refreshToken = opts.refreshToken ?? "test-refresh-token-placeholder";
  }

  // ------------------------------------------------------- device side

  private ensureFolders(display: string): void {
    const parts = display.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const p = "/" + parts.slice(0, i).join("/");
      const k = p.toLowerCase();
      if (!this.nodes.has(k)) {
        this.nodes.set(k, { display: p, folder: true });
        this.log.push({ seq: ++this.seq, key: k });
      }
    }
  }

  folder(display: string): void {
    this.ensureFolders(display + "/x");
  }

  /** Simulate the Manta (or anyone) writing a file through Dropbox sync. */
  put(display: string, data: Uint8Array | string): string {
    this.ensureFolders(display);
    const rev = (++this.revCounter).toString(16).padStart(9, "0");
    this.nodes.set(display.toLowerCase(), {
      display,
      folder: false,
      data: typeof data === "string" ? enc.encode(data) : data,
      rev,
    });
    this.log.push({ seq: ++this.seq, key: display.toLowerCase() });
    return rev;
  }

  file(path: string): Uint8Array | undefined {
    return this.nodes.get(path.toLowerCase())?.data;
  }

  uploads(): FakeCall[] {
    return this.calls.filter((c) => c.endpoint === "files/upload");
  }

  // ---------------------------------------------------------- helpers

  private meta(key: string): Record<string, unknown> {
    const n = this.nodes.get(key);
    if (!n) return { ".tag": "deleted", path_lower: key, path_display: key, name: key.split("/").pop() };
    const name = n.display.split("/").pop();
    if (n.folder) return { ".tag": "folder", path_lower: key, path_display: n.display, name, id: `id:${key}` };
    return {
      ".tag": "file",
      path_lower: key,
      path_display: n.display,
      name,
      id: `id:${key}`,
      rev: n.rev,
      size: n.data!.byteLength,
      server_modified: "2026-11-29T00:00:00Z",
    };
  }

  private inScope(scope: string, key: string, recursive: boolean): boolean {
    if (!key.startsWith(scope + "/")) return false;
    return recursive || !key.slice(scope.length + 1).includes("/");
  }

  private cursor(scope: string, recursive: boolean, seq: number): string {
    return b64(JSON.stringify({ scope, recursive, seq }));
  }

  // ------------------------------------------------------------ fetch

  fetch = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname !== "api.dropboxapi.com" && url.hostname !== "content.dropboxapi.com") {
      throw new Error(`FakeDropbox: unexpected host ${url.hostname}`);
    }
    if (url.pathname === "/oauth2/token") {
      const form = new URLSearchParams(new TextDecoder().decode(await req.arrayBuffer()));
      this.tokenRequests.push(form);
      this.calls.push({ endpoint: "oauth2/token" });
      if (
        form.get("grant_type") !== "refresh_token" ||
        form.get("client_id") !== this.appKey ||
        form.get("refresh_token") !== this.refreshToken
      ) {
        return jsonRes({ error: "invalid_grant" }, 400);
      }
      const token = `fake-access-${this.tokenRequests.length}`;
      this.validTokens.add(token);
      return jsonRes({ access_token: token, token_type: "bearer", expires_in: 14400 });
    }

    const endpoint = url.pathname.replace(/^\/2\//, "");
    const auth = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const argHeader = req.headers.get("dropbox-api-arg");
    const arg = argHeader ? JSON.parse(argHeader) : JSON.parse((await req.clone().text()) || "{}");
    this.calls.push({ endpoint, path: arg.path, mode: arg.mode });
    if (arg.path === "/" || arg.path === "") throw new Error("FakeDropbox: something tried to touch '/'");
    if (!this.validTokens.has(auth)) return jsonRes({ error_summary: "expired_access_token/" }, 401);

    switch (endpoint) {
      case "files/list_folder/get_latest_cursor":
        return jsonRes({ cursor: this.cursor(arg.path.toLowerCase(), !!arg.recursive, this.seq) });
      case "files/list_folder": {
        const scope = arg.path.toLowerCase();
        if (!this.nodes.get(scope)?.folder) return err409("path/not_found/");
        const entries = [...this.nodes.keys()]
          .filter((k) => this.inScope(scope, k, !!arg.recursive))
          .sort()
          .map((k) => this.meta(k));
        return jsonRes({ entries, cursor: this.cursor(scope, !!arg.recursive, this.seq), has_more: false });
      }
      case "files/list_folder/continue": {
        if (this.resetNextContinue) {
          this.resetNextContinue = false;
          return err409("reset/");
        }
        const c = JSON.parse(unb64(arg.cursor)) as { scope: string; recursive: boolean; seq: number };
        const changes = this.log.filter((l) => l.seq > c.seq && this.inScope(c.scope, l.key, c.recursive));
        const page = changes.slice(0, this.pageSize);
        const hasMore = changes.length > page.length;
        const nextSeq = hasMore ? page[page.length - 1]!.seq : this.seq;
        return jsonRes({
          entries: page.map((l) => this.meta(l.key)),
          cursor: this.cursor(c.scope, c.recursive, nextSeq),
          has_more: hasMore,
        });
      }
      case "files/download": {
        const n = this.nodes.get(String(arg.path).toLowerCase());
        if (!n || n.folder) return err409("path/not_found/");
        return new Response(n.data!.slice(), {
          headers: { "dropbox-api-result": JSON.stringify(this.meta(String(arg.path).toLowerCase())) },
        });
      }
      case "files/upload": {
        const key = String(arg.path).toLowerCase();
        const existing = this.nodes.get(key);
        if (existing && existing.folder) return err409("path/conflict/folder/");
        if (existing && arg.mode === "add") return err409("path/conflict/file/");
        const parent = key.slice(0, key.lastIndexOf("/"));
        if (parent && this.nodes.get(parent) && !this.nodes.get(parent)!.folder) return err409("path/conflict/file/");
        this.put(arg.path, new Uint8Array(await req.arrayBuffer()));
        return jsonRes(this.meta(key));
      }
      case "files/create_folder_v2": {
        const key = String(arg.path).toLowerCase();
        const n = this.nodes.get(key);
        if (n) return err409(n.folder ? "path/conflict/folder/" : "path/conflict/file/");
        const parent = key.slice(0, key.lastIndexOf("/"));
        if (parent && !this.nodes.get(parent)?.folder) return err409("path/not_found/");
        this.nodes.set(key, { display: arg.path, folder: true });
        this.log.push({ seq: ++this.seq, key });
        return jsonRes({ metadata: this.meta(key) });
      }
      default:
        return jsonRes({ error_summary: `unsupported_endpoint/${endpoint}` }, 400);
    }
  };
}
