#!/usr/bin/env node
/**
 * Offline loop for testing on the real tablet, with nothing deployed:
 *
 *   node scripts/local.ts typeset <file.md|.html|.txt|.pdf> <outdir> [title] [kind]
 *     -> <outdir>/<Title> [<docid>].pdf (copy this to the tablet), layout.json, pages/pNNN.png
 *
 *   node scripts/local.ts analyze <outdir> <file.pdf.mark>
 *     -> <outdir>/review/regions.json, overview-pNNN.png, annotated.pdf, and a printed summary
 *
 * Keep real handwriting under private/ (gitignored).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { deviceFilename, Kind, LayoutMap, newDocId, sha256Hex, type ContentType } from "@inkloop/core";
import { analyzePage, annotatedPdf, assembleRegions, decodePage, MarkFile, renderOverview } from "@inkloop/ink";
import { TypstEngine, typeset } from "@inkloop/render";

const pad = (n: number): string => String(n).padStart(3, "0");
const TYPES: Record<string, ContentType> = { ".md": "markdown", ".markdown": "markdown", ".html": "html", ".htm": "html", ".txt": "text", ".pdf": "pdf" };

async function cmdTypeset(file: string, outdir: string, title?: string, kind: Kind = "document"): Promise<void> {
  const contentType = TYPES[extname(file).toLowerCase()];
  if (!contentType) throw new Error(`unsupported file type: ${file}`);
  const wasm = readFileSync(new URL("../packages/render/wasm/inkloop_typst.wasm", import.meta.url));
  const engine = new TypstEngine(new WebAssembly.Module(wasm));
  const docId = newDocId();
  mkdirSync(join(outdir, "pages"), { recursive: true });
  const started = performance.now();
  const out = await typeset(
    engine,
    {
      docId,
      title: title ?? "",
      kind,
      profile: "review",
      revision: 1,
      date: new Date().toISOString().slice(0, 10),
      contentType,
      source: new Uint8Array(readFileSync(file)),
    },
    { onPage: (page, png) => writeFileSync(join(outdir, "pages", `p${pad(page)}.png`), png) },
  );
  const name = deviceFilename(title ?? out.sourceTitle ?? basename(file, extname(file)), docId);
  writeFileSync(join(outdir, name), out.pdf);
  writeFileSync(join(outdir, "layout.json"), JSON.stringify(out.layout, null, 2));
  console.log(`${out.layout.pages} pages in ${Math.round(performance.now() - started)} ms`);
  for (const w of out.warnings) console.log(`warning: ${w}`);
  console.log(`copy to the tablet: ${join(outdir, name)}`);
}

async function cmdAnalyze(outdir: string, markPath: string): Promise<void> {
  const layout = LayoutMap.parse(JSON.parse(readFileSync(join(outdir, "layout.json"), "utf8")));
  const pdfName = readdirSync(outdir).find((f) => f.endsWith(".pdf"));
  if (!pdfName) throw new Error(`no PDF in ${outdir}`);
  const bytes = new Uint8Array(readFileSync(markPath));
  const mark = MarkFile.parse(bytes);
  console.log(`signature ${mark.signature ?? "?"}, equipment ${mark.equipment ?? "?"}, status ${mark.status}`);
  const reviewDir = join(outdir, "review");
  mkdirSync(reviewDir, { recursive: true });
  const analyses = [];
  const inkPages = [];
  for (const ink of mark.inkPages()) {
    const analysis = analyzePage(ink, layout);
    analyses.push(analysis);
    inkPages.push(ink);
    const page = decodePage(new Uint8Array(readFileSync(join(outdir, "pages", `p${pad(ink.page)}.png`))));
    writeFileSync(join(reviewDir, `overview-p${pad(ink.page)}.png`), renderOverview(page, ink, analysis.clusters));
  }
  const regions = assembleRegions(mark, layout, await sha256Hex(bytes), analyses);
  writeFileSync(join(reviewDir, "regions.json"), JSON.stringify(regions, null, 2));
  writeFileSync(join(reviewDir, "annotated.pdf"), await annotatedPdf(new Uint8Array(readFileSync(join(outdir, pdfName))), inkPages));

  console.log(`pages with ink: ${regions.pages_with_ink.join(", ") || "none"}; done: ${regions.done}`);
  const labels = new Map(layout.fields.map((f) => [f.id, `${f.kind} "${f.label.slice(0, 40)}"`]));
  for (const f of regions.fields.filter((x) => x.state !== "empty")) {
    console.log(`  field ${f.field_id} ${labels.get(f.field_id) ?? ""}: ${f.state} (coverage ${f.coverage.toFixed(3)})`);
  }
  for (const c of regions.clusters) {
    console.log(`  cluster ${c.id} ${c.zone} ${Math.round(c.bbox_px.w)}x${Math.round(c.bbox_px.h)} px, blocks ${c.block_ids.slice(0, 2).join(",") || "-"}`);
  }
  console.log(`wrote ${reviewDir}`);
}

const [cmd, a, b, c, d] = process.argv.slice(2);
if (cmd === "typeset" && a && b) await cmdTypeset(a, b, c, d === undefined ? undefined : Kind.parse(d));
else if (cmd === "analyze" && a && b) await cmdAnalyze(a, b);
else {
  console.error("usage: node scripts/local.ts typeset <file> <outdir> [title] [kind] | analyze <outdir> <file.pdf.mark>");
  process.exit(2);
}
