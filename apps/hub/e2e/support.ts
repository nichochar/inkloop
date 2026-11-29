/**
 * E2E helpers: deterministic fake model providers for the real
 * `createBuildReview`, and pen strokes placed from the real layout map.
 */
import { env } from "cloudflare:workers";
import { keys, LayoutMap, PX_PER_PT, type ModelsConfig, type Rect } from "@inkloop/core";
import { InkCanvas, writeMark } from "@inkloop/ink/testing";
import { createBuildReview, type CompleteRequest, type CompleteResult, type ProviderResolver } from "@inkloop/interpret";
import type { BuildReview } from "@inkloop/core";

export const E = env as unknown as { ARTIFACTS: R2Bucket; REVIEW_PLAN_MD: ArrayBuffer; SAMPLE_PDF: ArrayBuffer; ARTICLE_HTML: ArrayBuffer };

export const NOTE_TEXT = "use a lease here";
export const ANSWER_TEXT = "90 s, it covers two syncs";

export interface ModelCall {
  model: string;
  role: "structure" | "transcribe" | "tiebreak";
}

/** Which call this is, from the response schema it asks for. */
function roleOf(req: CompleteRequest): ModelCall["role"] {
  const required = (req.schema.required ?? []) as string[];
  if (required.includes("annotations")) return "structure";
  return required.includes("alternatives") ? "transcribe" : "tiebreak";
}

interface ClusterLine {
  id: string;
  zone: string;
  blocks: string[];
}

/** Cluster lines as printed by interpret's structure prompt: `p1c1  body  x .. y ..  overlaps b3, b4`. */
function clustersIn(text: string): ClusterLine[] {
  return [...text.matchAll(/^(p\d+c\d+)\s+(margin|body|both)\s.*?(?:overlaps ([\w, -]+)|overlaps no block)$/gm)].map((m) => ({
    id: m[1]!,
    zone: m[2]!,
    blocks: m[3] ? m[3].split(",").map((s) => s.trim()) : [],
  }));
}

/**
 * Two vendors' worth of fake models. The structure pass groups each page's
 * clusters into one "circle" annotation on the body cluster's block, quoting
 * `quote` and treating margin clusters as its note. Every transcription reads
 * the answer box or the note, told apart by the crop's width: answer boxes
 * span the text column, notes sit in the narrow margin.
 */
export function fakeModels(opts: { quote?: string } = {}) {
  const calls: ModelCall[] = [];
  const complete = async (req: CompleteRequest): Promise<CompleteResult> => {
    const role = roleOf(req);
    calls.push({ model: req.model, role });
    if (role === "structure") {
      const text = req.user.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
      const clusters = clustersIn(text);
      const body = clusters.filter((c) => c.zone !== "margin");
      const margin = clusters.filter((c) => c.zone === "margin");
      if (!clusters.length) return { ok: true, json: { annotations: [] }, model: req.model };
      return {
        ok: true,
        model: req.model,
        json: {
          annotations: [
            {
              cluster_ids: clusters.map((c) => c.id),
              kind: "circle",
              intent: "comment",
              block_id: (body[0] ?? clusters[0]!).blocks[0] ?? null,
              quote: opts.quote ?? "",
              note_cluster_ids: margin.map((c) => c.id),
              confidence: "high",
            },
          ],
        },
      };
    }
    const png = req.user.find((p) => p.type === "image");
    const wide = png && png.type === "image" ? pngWidth(png.png) > 800 : false;
    const answer = wide ? ANSWER_TEXT : NOTE_TEXT;
    return { ok: true, model: req.model, json: role === "transcribe" ? { text: answer, alternatives: [] } : { text: answer } };
  };
  const resolveProvider = (_m: ModelsConfig): ProviderResolver => () => ({ complete });
  return { calls, buildReview: createBuildReview({ resolveProvider }) as BuildReview };
}

/** No provider for any model: the review is built from geometry alone (mode "none"). */
export const noModels = (): BuildReview => createBuildReview({ resolveProvider: () => () => null });

function pngWidth(png: Uint8Array): number {
  return new DataView(png.buffer, png.byteOffset + 16, 4).getUint32(0);
}

export async function layoutOf(itemId: string): Promise<LayoutMap> {
  const o = await E.ARTIFACTS.get(keys.layout(itemId));
  if (!o) throw new Error(`no layout for ${itemId}`);
  return LayoutMap.parse(await o.json());
}

const k = PX_PER_PT;

/** A tick inside a box given in pt. */
export function tick(c: InkCanvas, r: Rect): void {
  c.stroke([
    [(r.x + 0.2 * r.w) * k, (r.y + 0.55 * r.h) * k],
    [(r.x + 0.42 * r.w) * k, (r.y + 0.8 * r.h) * k],
    [(r.x + 0.85 * r.w) * k, (r.y + 0.15 * r.h) * k],
  ]);
}

/** A loop around a spot on the page (pt), plus a scribbled note in the right margin at the same height. */
export function circleWithNote(c: InkCanvas, xPt: number, yPt: number): void {
  c.ellipse(xPt * k, yPt * k, 26 * k, 9 * k);
  c.scribbleText(366 * k, (yPt - 7) * k, 3);
}

export function scribbleIn(c: InkCanvas, r: Rect): void {
  c.scribbleText((r.x + 10) * k, (r.y + 8) * k, 5);
}

export { InkCanvas, writeMark };
