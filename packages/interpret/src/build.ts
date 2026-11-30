import type {
  Annotation,
  BuildReview,
  CropRequest,
  InkCluster,
  InterpretInput,
  InterpretResult,
  ModelsConfig,
  Transcription,
  Unclassified,
} from "@inkloop/core";
import { Review, blocksOnPage, rectPxToPt } from "@inkloop/core";
import { planFields } from "./fields.ts";
import { attachToNotes, freeNote, isWriting, joinLeftover, largeEnough } from "./leftover.ts";
import { type ProviderResolver, defaultResolver } from "./providers/index.ts";
import { renderNotes, renderSummary } from "./render.ts";
import { type Grouped, type PageStructure, geometryStructure, structurePage } from "./structure.ts";
import { type ModelRef, NOT_TRANSCRIBED, type TranscribeHint, transcribeImage } from "./transcribe.ts";
import { cropRect, limiter, pageBoundsPx, unionPt, unionPx } from "./util.ts";

export const INTERPRET_VERSION = "interpret/1";

export interface BuildOptions {
  /** Chooses the provider for a model id. Defaults to the real Anthropic and Gemini clients keyed from `input.models`. */
  resolveProvider?: (models: ModelsConfig) => ProviderResolver;
  /** Model calls in flight at once, across pages and crops. */
  concurrency?: number;
}

/** Padding around a note's ink in its transcription crop. */
const NOTE_PAD_PX = 16;
/** Vertical padding of an annotation's context crop, so the printed line(s) beside the mark show. */
const CONTEXT_PAD_PX = 48;

export function noteCropName(annotationId: string): string {
  return `${annotationId}-note.png`;
}

export function inkCropName(clusterId: string): string {
  return `ink-${clusterId}.png`;
}

/** Close-up of left-out ink that may be a note on its own, named after its first cluster. */
export function freeNoteCropName(clusterId: string): string {
  return `note-${clusterId}.png`;
}

interface Resolved {
  transcribers: ModelRef[];
  structure?: ModelRef;
  tiebreak?: ModelRef;
  mode: Review["generator"]["mode"];
}

function resolveModels(models: ModelsConfig, resolve: ProviderResolver): Resolved {
  const ref = (id: string | undefined): ModelRef | undefined => {
    if (!id) return undefined;
    const provider = resolve(id);
    return provider ? { id, provider } : undefined;
  };
  const transcribers = [...new Set(models.transcribers)].flatMap((id) => ref(id) ?? []);
  if (transcribers.length === 0) return { transcribers, mode: "none" };
  return {
    transcribers,
    structure: ref(models.structure),
    // A tiebreak only has something to settle when two models read each note.
    tiebreak: transcribers.length > 1 ? ref(models.tiebreak) : undefined,
    mode: transcribers.length > 1 ? "two-model" : "single-model",
  };
}

/** Reading order: page, then top edge, then left edge. */
function readingOrder(a: Grouped, b: Grouped): number {
  if (a.page !== b.page) return a.page - b.page;
  const ra = unionPx(a.clusters);
  const rb = unionPx(b.clusters);
  return ra.y - rb.y || ra.x - rb.x;
}

export function createBuildReview(opts: BuildOptions = {}): BuildReview {
  return async (input: InterpretInput): Promise<InterpretResult> => {
    const { layout, regions } = input;
    const resolve = (opts.resolveProvider ?? ((m) => defaultResolver(m)))(input.models);
    const models = resolveModels(input.models, resolve);
    const run = limiter(opts.concurrency ?? 4);
    const bounds = pageBoundsPx(layout);
    const notices = new Set<string>();
    const notice = (m: string) => notices.add(m);
    const pagesOfBlock = new Map<string, Set<number>>();
    for (const b of layout.blocks) pagesOfBlock.set(b.id, (pagesOfBlock.get(b.id) ?? new Set()).add(b.page));
    const splitBlocks = new Set([...pagesOfBlock].filter(([, pages]) => pages.size > 1).map(([id]) => id));

    // 1. Structure pass, one call per page with clusters.
    const byPage = new Map<number, InkCluster[]>();
    for (const c of regions.clusters) {
      if (c.page < 1 || c.page > layout.pages) continue;
      byPage.set(c.page, [...(byPage.get(c.page) ?? []), c]);
    }
    const structure = models.structure;
    const pageResults: PageStructure[] = await Promise.all(
      [...byPage.entries()].map(async ([page, clusters]): Promise<PageStructure> => {
        const blocks = blocksOnPage(layout, page);
        if (!structure) return { groups: geometryStructure(clusters, blocks), unclassified: [] };
        let overview: Uint8Array;
        try {
          overview = await input.loadOverview(page);
        } catch {
          return { groups: geometryStructure(clusters, blocks), unclassified: [], fallback: "overview unavailable" };
        }
        return run(() =>
          structurePage({
            provider: structure.provider,
            model: structure.id,
            page,
            pages: layout.pages,
            overview,
            clusters,
            blocks,
            splitBlocks,
            notice,
          }),
        );
      }),
    );

    const transcribe = async (cropName: string, hint: TranscribeHint = {}) => {
      if (models.mode === "none") return NOT_TRANSCRIBED;
      const png = await input.loadCrop(cropName);
      return transcribeImage(png, models, run, notice, hint);
    };
    const crops: CropRequest[] = [];

    // 2. Ink the structure pass left out. Strokes beside a note's writing join
    // that note; other left-out ink is joined by proximity and, when it is
    // large enough, read like any note. What reads as writing becomes a note
    // of its own; the rest is unclassified. Nothing is dropped.
    const attached = attachToNotes(
      pageResults.flatMap((p) => p.groups),
      pageResults.flatMap((p) => p.unclassified),
    );
    const components = joinLeftover(attached.leftover);
    const candidates = models.mode === "none" ? [] : components.filter(largeEnough);
    const candidateCrops: CropRequest[] = candidates.map((cs) => ({
      name: freeNoteCropName(cs[0]!.id),
      page: cs[0]!.page,
      rect_px: cropRect(unionPx(cs), NOTE_PAD_PX, bounds),
    }));
    if (candidateCrops.length) {
      crops.push(...candidateCrops);
      await input.makeCrops(candidateCrops);
    }
    const readings = await Promise.all(candidateCrops.map((c) => transcribe(c.name)));
    /** Free notes are read before ids exist (ids follow reading order, which they are part of). */
    const readNotes = new Map<Grouped, Transcription>();
    const leftover: InkCluster[] = [];
    for (const cs of components) {
      const i = candidates.indexOf(cs);
      const reading = i >= 0 ? readings[i] : undefined;
      if (reading && isWriting(reading)) {
        const g = freeNote(cs, blocksOnPage(layout, cs[0]!.page));
        readNotes.set(g, reading);
        attached.groups.push(g);
      } else {
        leftover.push(...cs);
      }
    }
    const groups = attached.groups.sort(readingOrder);
    leftover.sort((a, b) => a.page - b.page || a.bbox_px.y - b.bbox_px.y || a.bbox_px.x - b.bbox_px.x);

    // 3. Ids and crops.
    const mainCrops: CropRequest[] = [];
    const named = groups.map((g, i) => {
      const id = `a${i + 1}`;
      const ink = unionPx(g.clusters);
      // Full page width so the printed line(s) beside the mark are in the picture with the note.
      const context = cropRect({ x: 0, y: ink.y, w: bounds.w, h: ink.h }, CONTEXT_PAD_PX, bounds);
      mainCrops.push({ name: `${id}.png`, page: g.page, rect_px: context });
      let noteCrop: string | undefined;
      if (g.noteClusters.length && !readNotes.has(g)) {
        noteCrop = noteCropName(id);
        mainCrops.push({ name: noteCrop, page: g.page, rect_px: cropRect(unionPx(g.noteClusters), NOTE_PAD_PX, bounds) });
      }
      return { id, group: g, noteCrop };
    });
    const unclassified: Unclassified[] = leftover.map((c) => {
      const name = inkCropName(c.id);
      mainCrops.push({ name, page: c.page, rect_px: cropRect(c.bbox_px, NOTE_PAD_PX, bounds) });
      const r = rectPxToPt(c.bbox_px);
      return { cluster_id: c.id, page: c.page, region_pt: r, crop: name };
    });
    const fieldPlans = planFields(layout, regions);
    for (const p of fieldPlans) if (p.crop) mainCrops.push(p.crop);

    if (mainCrops.length) {
      crops.push(...mainCrops);
      await input.makeCrops(mainCrops);
    }

    // 4. Transcription.
    const [notes, answers] = await Promise.all([
      Promise.all(named.map((n) => readNotes.get(n.group) ?? (n.noteCrop ? transcribe(n.noteCrop) : Promise.resolve(undefined)))),
      Promise.all(fieldPlans.map((p) => (p.transcribe && p.crop ? transcribe(p.crop.name, p.math ? { math: true } : {}) : Promise.resolve(undefined)))),
    ]);

    // 5. Assemble.
    const annotations: Annotation[] = named.map(({ id, group: g }, i) => {
      const src = g.block?.src;
      const a: Annotation = {
        id,
        kind: g.kind,
        intent: g.intent,
        confidence: g.confidence,
        source: g.source,
        target: {
          page: g.page,
          ...(g.block ? { block_id: g.block.id } : {}),
          ...(src ? { source_lines: { start_line: src.start_line, end_line: src.end_line } } : {}),
          ...(g.quote ? { quote: g.quote } : {}),
          quote_verified: g.quoteVerified,
          ...(g.context ? { context: g.context } : {}),
          region_pt: unionPt(g.clusters),
        },
        cluster_ids: g.clusters.map((c) => c.id),
        crop: `${id}.png`,
      };
      const note = notes[i];
      if (note) a.note = note;
      return a;
    });
    const fields = fieldPlans.map((p, i) => {
      const answer = answers[i];
      return answer ? { ...p.field, answer } : p.field;
    });

    const usedModels =
      models.mode === "none"
        ? []
        : [...new Set([...models.transcribers.map((m) => m.id), ...(models.structure ? [models.structure.id] : []), ...(models.tiebreak ? [models.tiebreak.id] : [])])];

    const draft = {
      schema: "inkloop.review.v2" as const,
      review_id: input.reviewId,
      item_id: input.item.id,
      created_at: input.now.toISOString(),
      doc: {
        doc_id: input.item.docId,
        title: input.item.title,
        kind: input.item.kind,
        profile: input.item.profile,
        revision: input.item.revision,
        ...(input.item.threadKey ? { thread_key: input.item.threadKey } : {}),
        pages: layout.pages,
      },
      ...(input.item.context !== undefined ? { context: input.item.context } : {}),
      done_via: input.doneVia,
      mark_sha256: regions.mark_sha256,
      fields,
      annotations,
      unclassified,
      summary_markdown: "",
      generator: { mode: models.mode, models: usedModels, version: INTERPRET_VERSION },
      artifacts: {
        annotated_pdf: "annotated.pdf",
        summary: "summary.md",
        notes: "notes.md",
        crops: crops.map((c) => c.name),
      },
    };
    const summaryMd = renderSummary(Review.parse(draft), { layout, notices: [...notices] });
    const review = Review.parse({ ...draft, summary_markdown: summaryMd });
    const notesMd = renderNotes(review, { layout });
    return { review, summaryMd, notesMd };
  };
}

export const buildReview: BuildReview = createBuildReview();
