const BASE_HEADERS = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
} as const;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...BASE_HEADERS, ...headers },
  });
}

export function text(body: string, status = 200, contentType = "text/plain; charset=utf-8"): Response {
  return new Response(body, { status, headers: { "content-type": contentType, ...BASE_HEADERS } });
}

/** Every API error is `{error: {code, message, ...details}}`. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }

  toResponse(): Response {
    const headers: Record<string, string> = {};
    if (typeof this.details.retry_after === "number") headers["retry-after"] = String(this.details.retry_after);
    return json({ error: { code: this.code, message: this.message, ...this.details } }, this.status, headers);
  }
}

/** Read a body with a hard byte cap (Content-Length is only a hint). */
export async function readBodyCapped(req: Request, maxBytes: number): Promise<Uint8Array> {
  const cl = Number(req.headers.get("content-length") ?? "0");
  if (cl > maxBytes) throw new HttpError(413, "too_large", `body exceeds ${maxBytes} bytes`);
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, "too_large", `body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

export function mediaType(req: Request): string {
  return (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
}

/** Parse a capped body as multipart/form-data (the Request is rebuilt so the cap applies first). */
export async function readForm(req: Request, maxBytes: number): Promise<FormData> {
  const body = await readBodyCapped(req, maxBytes);
  try {
    return await new Request(req.url, { method: "POST", headers: { "content-type": req.headers.get("content-type")! }, body }).formData();
  } catch {
    throw new HttpError(400, "bad_multipart", "could not parse multipart/form-data body");
  }
}

export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const body = await readBodyCapped(req, maxBytes);
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new HttpError(400, "bad_json", "body is not valid JSON");
  }
}

export type Params = Record<string, string>;
type Handler<C> = (req: Request, params: Params, ctx: C) => Promise<Response>;

/**
 * Minimal method + path router. Patterns use `:name` for one segment and a
 * trailing `*` for the rest of the path (exposed as `params["*"]`).
 */
export class Router<C> {
  private routes: { method: string; parts: string[]; handler: Handler<C> }[] = [];

  on(method: string, pattern: string, handler: Handler<C>): this {
    this.routes.push({ method, parts: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  async handle(req: Request, ctx: C): Promise<Response> {
    const segs = new URL(req.url).pathname.split("/").filter(Boolean);
    let pathMatched = false;
    for (const r of this.routes) {
      const params = match(r.parts, segs);
      if (!params) continue;
      pathMatched = true;
      if (r.method === req.method || (r.method === "GET" && req.method === "HEAD")) return r.handler(req, params, ctx);
    }
    if (pathMatched) throw new HttpError(405, "method_not_allowed", `${req.method} is not supported here`);
    throw new HttpError(404, "not_found", "no such route");
  }
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "bad_path", "malformed percent-encoding in path");
  }
}

function match(parts: string[], segs: string[]): Params | null {
  const params: Params = {};
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p === "*") {
      if (i >= segs.length) return null;
      params["*"] = segs.slice(i).map(decode).join("/");
      return params;
    }
    const s = segs[i];
    if (s === undefined) return null;
    if (p.startsWith(":")) params[p.slice(1)] = decode(s);
    else if (p !== s) return null;
  }
  return parts.length === segs.length ? params : null;
}
