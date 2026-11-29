import type { AnnotationKind, Confidence, InkCluster, Intent, LayoutBlock } from "@inkloop/core";
import { rectPxToPt } from "@inkloop/core";
import { callModel } from "./call.ts";
import { STRUCTURE_SYSTEM, structureUserText } from "./prompts.ts";
import type { Provider } from "./providers/types.ts";
import { verifyQuote } from "./quote.ts";
import { STRUCTURE_JSON_SCHEMA, StructureResponse } from "./schemas.ts";
import { capConfidence, lowerConfidence, unionPx } from "./util.ts";

/** An annotation before it has an id: everything the structure pass decides, already checked against geometry. */
export interface Grouped {
  page: number;
  clusters: InkCluster[];
  /** Clusters holding handwriting to transcribe (a subset of `clusters`). */
  noteClusters: InkCluster[];
  kind: AnnotationKind;
  intent: Intent;
  confidence: Confidence;
  source: string;
  block?: LayoutBlock;
  quote?: string;
  quoteVerified: boolean;
  context?: string;
}

export interface PageStructure {
  groups: Grouped[];
  /** Clusters the model left out. Never dropped: they are reported as unclassified ink. */
  unclassified: InkCluster[];
  /** Why the model's grouping was not used, when it was not. */
  fallback?: string;
}

/** A placed PDF page has no text to check against; the model read the words from the image. */
function isOpaque(block: LayoutBlock): boolean {
  return block.type === "page" || block.text.trim() === "";
}

/** The block geometry suggests for a set of clusters: the nearest block of the first body cluster, else of any cluster. */
function geometryBlock(clusters: InkCluster[], blocks: Map<string, LayoutBlock>): LayoutBlock | undefined {
  const ordered = [...clusters.filter((c) => c.zone !== "margin"), ...clusters.filter((c) => c.zone === "margin")];
  for (const c of ordered) {
    for (const id of c.block_ids) {
      const b = blocks.get(id);
      if (b) return b;
    }
  }
  return undefined;
}

/** Vertical centre of the marking ink (notes in the margin excluded when there is a mark) as a fraction of the block's height. */
function markPosition(clusters: InkCluster[], block: LayoutBlock): number | undefined {
  const marks = clusters.some((c) => c.zone !== "margin") ? clusters.filter((c) => c.zone !== "margin") : clusters;
  const r = rectPxToPt(unionPx(marks));
  const h = block.y1 - block.y0;
  if (h <= 0) return undefined;
  return (r.y + r.h / 2 - block.y0) / h;
}

/**
 * One annotation per cluster, decided by geometry alone. Used when no model is
 * configured and when the structure model's answer for a page is unusable, so
 * that ink is never lost. Margin clusters are presumed to be notes.
 */
export function geometryStructure(clusters: InkCluster[], pageBlocks: LayoutBlock[]): Grouped[] {
  const blocks = new Map(pageBlocks.map((b) => [b.id, b]));
  return clusters.map((c) => {
    const isNote = c.zone === "margin";
    return {
      page: c.page,
      clusters: [c],
      noteClusters: isNote ? [c] : [],
      kind: isNote ? "margin_note" : "other",
      intent: "comment",
      confidence: "low",
      source: "geometry",
      block: geometryBlock([c], blocks),
      quoteVerified: false,
    };
  });
}

/**
 * Turns the structure model's proposal into annotations, trusting it only for
 * what geometry cannot know. Cluster ids must exist on the page and are used
 * at most once (first claim wins); a note cluster must be part of its
 * annotation; the target block must exist on the page; quotes are checked
 * against the block text; source lines and regions come from the layout.
 */
export function enforceStructure(
  proposal: StructureResponse,
  clusters: InkCluster[],
  pageBlocks: LayoutBlock[],
  modelId: string,
  /** Ids of blocks that continue on another page; their text cannot be located by height. */
  splitBlocks: ReadonlySet<string> = new Set(),
): PageStructure {
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const blocks = new Map(pageBlocks.map((b) => [b.id, b]));
  const used = new Set<string>();
  const groups: Grouped[] = [];

  for (const a of proposal.annotations) {
    const claim = (id: string): InkCluster | undefined => {
      const c = byId.get(id.trim());
      if (!c || used.has(c.id)) return undefined;
      used.add(c.id);
      return c;
    };
    const mine: InkCluster[] = [];
    for (const id of a.cluster_ids) {
      const c = claim(id);
      if (c) mine.push(c);
    }
    // A note id the model forgot to list under cluster_ids still belongs to this annotation.
    for (const id of a.note_cluster_ids) {
      if (!mine.some((c) => c.id === id.trim())) {
        const c = claim(id);
        if (c) mine.push(c);
      }
    }
    if (mine.length === 0) continue;
    const noteIds = new Set(a.note_cluster_ids.map((s) => s.trim()));
    const noteClusters = mine.filter((c) => noteIds.has(c.id));

    let confidence = a.confidence;
    let block: LayoutBlock | undefined;
    if (a.block_id !== null) {
      block = blocks.get(a.block_id.trim());
      if (!block) {
        block = geometryBlock(mine, blocks);
        confidence = lowerConfidence(confidence);
      }
    }

    let quote: string | undefined;
    let quoteVerified = false;
    let context: string | undefined;
    const rawQuote = a.quote.trim();
    if (rawQuote) {
      if (block && !isOpaque(block)) {
        const check = verifyQuote(rawQuote, block.text, splitBlocks.has(block.id) ? undefined : markPosition(mine, block));
        quote = check.quote;
        quoteVerified = check.verified;
        context = check.context;
        if (!check.verified || check.ambiguous) confidence = lowerConfidence(confidence);
      } else {
        quote = rawQuote;
        if (!block) confidence = lowerConfidence(confidence);
      }
    }
    if (block && isOpaque(block)) confidence = capConfidence(confidence, "medium");

    groups.push({
      page: mine[0]!.page,
      clusters: mine,
      noteClusters,
      kind: a.kind,
      intent: a.intent,
      confidence,
      source: `model:${modelId}`,
      block,
      quote,
      quoteVerified,
      context,
    });
  }

  return { groups, unclassified: clusters.filter((c) => !used.has(c.id)) };
}

export async function structurePage(args: {
  provider: Provider;
  model: string;
  page: number;
  pages: number;
  overview: Uint8Array;
  clusters: InkCluster[];
  blocks: LayoutBlock[];
  splitBlocks?: ReadonlySet<string>;
  notice?: (message: string) => void;
}): Promise<PageStructure> {
  const res = await callModel(
    args.provider,
    {
      model: args.model,
      system: STRUCTURE_SYSTEM,
      user: [
        { type: "image", png: args.overview, detail: "default" },
        { type: "text", text: structureUserText({ page: args.page, pages: args.pages, blocks: args.blocks, clusters: args.clusters }) },
      ],
      schema: STRUCTURE_JSON_SCHEMA,
      maxTokens: 8000,
      reasoning: "low",
    },
    StructureResponse,
    args.notice,
  );
  if (!res.ok) {
    return { groups: geometryStructure(args.clusters, args.blocks), unclassified: [], fallback: res.reason };
  }
  return enforceStructure(res.value, args.clusters, args.blocks, res.model, args.splitBlocks);
}
