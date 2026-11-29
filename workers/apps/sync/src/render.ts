/**
 * Client for inkloop-render (the Container running `inkloop serve`).
 *   POST /typeset  JSON {markdown, title, doc_id, revision} -> application/pdf
 *   POST /render   multipart {pdf, mark, source.md?, meta}  -> application/x-tar
 *                  (or 200 JSON {status:"no_marks"} when the mark has no ink)
 * The Container holds no secrets and never talks to Dropbox: bytes in, bytes out.
 */

export interface Fetchish {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface TypesetRequest {
  markdown: string;
  title: string;
  doc_id: string;
  revision: number;
  date?: string; // YYYY-MM-DD printed on the plan
}

export interface RenderRequest {
  pdf: Uint8Array;
  pdfName: string;
  mark: Uint8Array;
  source?: string | null;
  meta: Record<string, unknown>;
}

export type RenderResult =
  | { status: "no_marks"; reason: string }
  | { status: "written"; tar: Uint8Array; reviewId: string | null };

export interface RenderClient {
  typeset(req: TypesetRequest): Promise<Uint8Array>;
  render(req: RenderRequest): Promise<RenderResult>;
}

export class RenderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "RenderError";
  }
}

async function failure(res: Response, what: string): Promise<RenderError> {
  let detail = "";
  try {
    detail = (await res.text()).slice(0, 500);
  } catch {
    /* ignore */
  }
  return new RenderError(`render ${what} failed: HTTP ${res.status} ${detail}`, res.status);
}

export class HttpRenderClient implements RenderClient {
  constructor(
    private readonly target: Fetchish,
    private readonly base = "http://inkloop-render",
  ) {}

  async typeset(req: TypesetRequest): Promise<Uint8Array> {
    const res = await this.target.fetch(`${this.base}/typeset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) throw await failure(res, "/typeset");
    return new Uint8Array(await res.arrayBuffer());
  }

  async render(req: RenderRequest): Promise<RenderResult> {
    const form = new FormData();
    form.append("pdf", new Blob([req.pdf], { type: "application/pdf" }), req.pdfName);
    form.append("mark", new Blob([req.mark], { type: "application/octet-stream" }), req.pdfName + ".mark");
    if (req.source) form.append("source.md", new Blob([req.source], { type: "text/markdown" }), "source.md");
    form.append("meta", JSON.stringify({ pdf_name: req.pdfName, ...req.meta }));
    const res = await this.target.fetch(`${this.base}/render`, { method: "POST", body: form });
    if (!res.ok) throw await failure(res, "/render");
    const type = res.headers.get("content-type") ?? "";
    if (type.startsWith("application/json")) {
      const j = (await res.json()) as { status?: string; reason?: string };
      if (j.status === "no_marks") return { status: "no_marks", reason: j.reason ?? "no ink" };
      throw new RenderError(`unexpected /render JSON: ${JSON.stringify(j).slice(0, 200)}`, res.status);
    }
    return {
      status: "written",
      tar: new Uint8Array(await res.arrayBuffer()),
      reviewId: res.headers.get("x-inkloop-review-id"),
    };
  }
}
