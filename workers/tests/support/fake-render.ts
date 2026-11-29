import { parsePdfName, writeTar } from "@inkloop/shared";
import type { RenderClient, RenderRequest, RenderResult, TypesetRequest } from "../../apps/sync/src/render";

/** Stand-in for the render Container: deterministic, records every call. */
export class FakeRender implements RenderClient {
  typesetCalls: TypesetRequest[] = [];
  renderCalls: RenderRequest[] = [];
  noMarks = false;
  failTypeset = 0;

  async typeset(req: TypesetRequest): Promise<Uint8Array> {
    this.typesetCalls.push(req);
    if (this.failTypeset > 0) {
      this.failTypeset--;
      throw new Error("fake typeset failure");
    }
    return new TextEncoder().encode(`%PDF-1.7 fake plan ${req.doc_id}\n%%EOF\n`);
  }

  async render(req: RenderRequest): Promise<RenderResult> {
    this.renderCalls.push(req);
    if (this.noMarks) return { status: "no_marks", reason: "mark file has pages but no ink" };
    const docId = parsePdfName(req.pdfName)?.docId ?? null;
    const reviewId = `${docId ?? "nodoc"}-r1-20300101T0000${String(this.renderCalls.length).padStart(2, "0")}Z`;
    const summary = `# Review of ${req.pdfName}\n\n- see \`crops/p001-pair-r01-r02.png\`\n`;
    const manifest = {
      schema: "inkloop.review.v1",
      event: "review.draft",
      review_id: reviewId,
      doc: { id: docId, revision: 1, title: "fake" },
      verdict: null,
      summary_markdown: summary,
      artifacts: {
        summary_md: { path: "summary.md" },
        annotated_pdf: { path: "annotated.pdf" },
        pair_crops: [{ page: 1, regions: [1, 2], path: "crops/p001-pair-r01-r02.png" }],
      },
    };
    const tar = writeTar([
      { name: "manifest.json", data: JSON.stringify(manifest) },
      { name: "summary.md", data: summary },
      { name: "annotated.pdf", data: "%PDF-annotated" },
      { name: "crops/p001-pair-r01-r02.png", data: new Uint8Array([137, 80, 78, 71]) },
    ]);
    return { status: "written", tar, reviewId };
  }
}
