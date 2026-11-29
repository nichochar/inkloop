/**
 * Fakes for press (RPC) and `buildReview`. Press writes real objects into the
 * local R2 bucket so the hub's reads behave as in production.
 *
 * Test `.mark` format: the bytes are JSON `{"pages":[1],"done":false}`;
 * `{"pages":[]}` is an empty sidecar.
 */
import {
  keys,
  PAGE_HEIGHT_PT,
  PAGE_WIDTH_PT,
  PRESS_REJECT_PREFIX,
  type BuildReview,
  type CropRequest,
  type InkInspection,
  type InkRegions,
  type InterpretInput,
  type LayoutMap,
  type PressService,
  type Review,
  type TypesetRequest,
  type TypesetResult,
} from "@inkloop/core";

export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function mark(pages: number[], done = false): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ pages, done, nonce: Math.random() }));
}

export class FakePress implements PressService {
  calls: string[] = [];
  /** Errors thrown by the next typeset calls, in order. */
  typesetErrors: Error[] = [];
  /** Returned as `sourceTitle` (the title press found in the source). */
  sourceTitle: string | undefined;

  constructor(private readonly bucket: R2Bucket) {}

  private async readMark(itemId: string, sha: string): Promise<{ pages: number[]; done: boolean }> {
    const obj = await this.bucket.get(keys.mark(itemId, sha));
    if (!obj) throw new Error(`fake press: mark ${sha} missing`);
    return JSON.parse(await obj.text()) as { pages: number[]; done: boolean };
  }

  async typeset(req: TypesetRequest): Promise<TypesetResult> {
    this.calls.push(`typeset:${req.itemId}`);
    const err = this.typesetErrors.shift();
    if (err) throw err;
    const ext = { markdown: "md", html: "html", text: "txt", pdf: "pdf" }[req.contentType] as "md";
    if (!(await this.bucket.head(keys.source(req.itemId, ext)))) throw new Error(`${PRESS_REJECT_PREFIX}source missing`);
    const pdf = new TextEncoder().encode(`%PDF-1.7 fake ${req.docId} ${req.title}`);
    const layout: LayoutMap = {
      schema: "inkloop.layout.v1",
      doc_id: req.docId,
      pages: 1,
      page_size_pt: { w: PAGE_WIDTH_PT, h: PAGE_HEIGHT_PT },
      px_per_pt: 1920 / PAGE_WIDTH_PT,
      text_right_edge_pt: 350.8,
      blocks: [{ id: "b1", page: 1, y0: 40, y1: 80, type: "paragraph", src: { start_line: 1, end_line: 1 }, text: "Body." }],
      fields: [{ id: "done-p1", kind: "done", page: 1, rect_pt: { x: 400, y: 590, w: 20, h: 14 }, label: "Done" }],
    };
    await Promise.all([
      this.bucket.put(keys.pdf(req.itemId), pdf),
      this.bucket.put(keys.layout(req.itemId), JSON.stringify(layout)),
      this.bucket.put(keys.pagePng(req.itemId, 1), PNG),
    ]);
    return { pages: 1, pdfBytes: pdf.byteLength, warnings: [], ...(this.sourceTitle ? { sourceTitle: this.sourceTitle } : {}) };
  }

  async inspectInk(req: { itemId: string; markSha256: string }): Promise<InkInspection> {
    this.calls.push(`inspect:${req.markSha256.slice(0, 8)}`);
    const m = await this.readMark(req.itemId, req.markSha256);
    return { status: m.pages.length ? "ok" : "empty", pagesWithInk: m.pages, done: m.done };
  }

  async analyzeInk(req: { itemId: string; reviewId: string; markSha256: string }): Promise<InkRegions> {
    this.calls.push(`analyze:${req.reviewId}`);
    const m = await this.readMark(req.itemId, req.markSha256);
    const regions: InkRegions = {
      schema: "inkloop.regions.v1",
      mark_sha256: req.markSha256,
      status: m.pages.length ? "ok" : "empty",
      pages_with_ink: m.pages,
      done: m.done,
      fields: [{ field_id: "done-p1", state: m.done ? "marked" : "empty", coverage: m.done ? 0.4 : 0 }],
      clusters: m.pages.map((p, i) => ({
        id: `p${p}c${i + 1}`,
        page: p,
        bbox_px: { x: 100, y: 200, w: 300, h: 60 },
        ink_px: 900,
        zone: "body" as const,
        block_ids: ["b1"],
      })),
    };
    await Promise.all([
      this.bucket.put(keys.regions(req.itemId, req.reviewId), JSON.stringify(regions)),
      ...m.pages.map((p) => this.bucket.put(keys.overview(req.itemId, req.reviewId, p), PNG)),
      this.bucket.put(keys.annotatedPdf(req.itemId, req.reviewId), "%PDF-1.7 annotated"),
    ]);
    return regions;
  }

  async crop(req: { itemId: string; reviewId: string; markSha256: string; crops: CropRequest[] }): Promise<{ written: string[] }> {
    this.calls.push(`crop:${req.crops.map((c) => c.name).join(",")}`);
    await Promise.all(req.crops.map((c) => this.bucket.put(keys.crop(req.itemId, req.reviewId, c.name), PNG)));
    return { written: req.crops.map((c) => c.name) };
  }
}

/** A `buildReview` that exercises every callback and returns one annotation per inked page. */
export function fakeBuildReview(log: InterpretInput[] = []): BuildReview {
  return async (input) => {
    log.push(input);
    const pages = input.regions.pages_with_ink;
    for (const p of pages) {
      const png = await input.loadOverview(p);
      if (png.byteLength === 0) throw new Error("empty overview");
    }
    const crops = pages.map((p, i) => ({ name: `a${i + 1}.png`, page: p, rect_px: { x: 100, y: 200, w: 300, h: 60 } }));
    await input.makeCrops(crops);
    for (const c of crops) await input.loadCrop(c.name);
    const summary = `# Review of ${input.item.title}\n\n${crops.length} annotations.\n`;
    const review: Review = {
      schema: "inkloop.review.v2",
      review_id: input.reviewId,
      item_id: input.item.id,
      created_at: input.now.toISOString(),
      doc: {
        doc_id: input.item.docId,
        title: input.item.title,
        kind: input.item.kind,
        profile: input.item.profile,
        revision: input.item.revision,
        pages: input.layout.pages,
      },
      context: input.item.context,
      done_via: input.doneVia,
      mark_sha256: input.regions.mark_sha256,
      fields: [],
      annotations: crops.map((c, i) => ({
        id: `a${i + 1}`,
        kind: "underline" as const,
        intent: "comment" as const,
        confidence: "high" as const,
        source: "geometry",
        target: { page: c.page, quote_verified: false, region_pt: { x: 24, y: 48, w: 72, h: 14 } },
        cluster_ids: [`p${c.page}c${i + 1}`],
        crop: c.name,
      })),
      unclassified: [],
      summary_markdown: summary,
      generator: { mode: "none", models: [], version: "fake" },
      artifacts: { annotated_pdf: "annotated.pdf", summary: "summary.md", notes: "notes.md", crops: crops.map((c) => c.name) },
    };
    const notes = [`# ${input.item.title}`, "", "Highlights and notes.", "", ...pages.flatMap((p) => [`## Page ${p}`, "", "> a **marked** passage", "", "a margin note", ""])].join("\n");
    return { review, summaryMd: summary, notesMd: notes };
  };
}
