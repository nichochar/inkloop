import type { CropRequest, InkCluster, InkRegions, InterpretInput, LayoutMap, ModelsConfig } from "@inkloop/core";
import { PX_PER_PT } from "@inkloop/core";
import type { CompleteRequest, CompleteResult, Provider } from "../src/providers/types.ts";
import { STRUCTURE_SYSTEM, TIEBREAK_SYSTEM, TRANSCRIBE_SYSTEM } from "../src/prompts.ts";

/** A rect given in pt, as device px. */
export function px(x: number, y: number, w: number, h: number) {
  return { x: x * PX_PER_PT, y: y * PX_PER_PT, w: w * PX_PER_PT, h: h * PX_PER_PT };
}

export function cluster(id: string, page: number, zone: InkCluster["zone"], rectPt: [number, number, number, number], blocks: string[] = []): InkCluster {
  return { id, page, bbox_px: px(...rectPt), ink_px: 500, zone, block_ids: blocks };
}

export const layout: LayoutMap = {
  schema: "inkloop.layout.v1",
  doc_id: "a1b2c3",
  pages: 2,
  page_size_pt: { w: 460.8, h: 614.4 },
  px_per_pt: PX_PER_PT,
  text_right_edge_pt: 350.8,
  blocks: [
    { id: "b1", page: 1, y0: 40, y1: 60, type: "heading", src: { start_line: 1, end_line: 1 }, text: "Cache invalidation plan" },
    {
      id: "b2",
      page: 1,
      y0: 70,
      y1: 130,
      type: "paragraph",
      src: { start_line: 3, end_line: 6 },
      text: "Today the cache is invalidated on every write, which means the hit rate collapses under load. We propose to invali-\ndate only when the “schema version” changes.",
    },
    {
      id: "b3",
      page: 1,
      y0: 140,
      y1: 200,
      type: "code",
      src: { start_line: 8, end_line: 11 },
      text: "def get_user(user_id):\n    return cache.get(user_id) or db.load(user_id)",
    },
    { id: "b4", page: 2, y0: 40, y1: 100, type: "paragraph", src: { start_line: 13, end_line: 15 }, text: "Rollout happens in two stages over a week." },
  ],
  fields: [
    { id: "cb1", kind: "checkbox", page: 2, rect_pt: { x: 36, y: 120, w: 10, h: 10 }, label: "Ship behind a flag" },
    { id: "cb2", kind: "checkbox", page: 2, rect_pt: { x: 36, y: 140, w: 10, h: 10 }, label: "Write the migration" },
    { id: "cb3", kind: "checkbox", page: 2, rect_pt: { x: 36, y: 160, w: 10, h: 10 }, label: "Tell the on-call team" },
    { id: "ans1", kind: "answer", page: 2, rect_pt: { x: 36, y: 200, w: 300, h: 60 }, label: "What is the rollback plan?" },
    { id: "ans2", kind: "answer", page: 2, rect_pt: { x: 36, y: 280, w: 300, h: 60 }, label: "Anything else?" },
    { id: "done-p1", kind: "done", page: 1, rect_pt: { x: 400, y: 580, w: 14, h: 14 }, label: "Done" },
    { id: "done-p2", kind: "done", page: 2, rect_pt: { x: 400, y: 580, w: 14, h: 14 }, label: "Done" },
  ],
};

/**
 * Page 1: a strike-through over "on every write" (p1c1) with a margin note
 * joined by an arrow (p1c2, p1c3), an underline in the code block (p1c4), and
 * a stray dot (p1c5). Page 2: a margin note (p2c1).
 */
export const clusters: InkCluster[] = [
  cluster("p1c1", 1, "body", [120, 78, 80, 6], ["b2"]),
  cluster("p1c2", 1, "both", [200, 78, 160, 8], ["b2"]),
  cluster("p1c3", 1, "margin", [360, 70, 90, 30], ["b2"]),
  cluster("p1c4", 1, "body", [40, 150, 120, 4], ["b3"]),
  cluster("p1c5", 1, "body", [300, 300, 3, 3], []),
  cluster("p2c1", 2, "margin", [360, 50, 90, 40], ["b4"]),
];

export const regions: InkRegions = {
  schema: "inkloop.regions.v1",
  mark_sha256: "f".repeat(64),
  status: "ok",
  pages_with_ink: [1, 2],
  done: true,
  fields: [
    { field_id: "cb1", state: "marked", coverage: 0.4 },
    { field_id: "cb2", state: "empty", coverage: 0 },
    { field_id: "cb3", state: "ambiguous", coverage: 0.05 },
    { field_id: "ans1", state: "marked", coverage: 0.1 },
    { field_id: "ans2", state: "empty", coverage: 0 },
    { field_id: "done-p1", state: "empty", coverage: 0 },
    { field_id: "done-p2", state: "marked", coverage: 0.3 },
  ],
  clusters,
};

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Images in tests are their own names, so a fake model can tell which crop it was shown. */
export function imageName(req: CompleteRequest): string {
  const img = req.user.find((p) => p.type === "image");
  return img && img.type === "image" ? dec.decode(img.png) : "";
}

export type Call = { req: CompleteRequest; role: "structure" | "transcribe" | "tiebreak" };

export function roleOf(req: CompleteRequest): Call["role"] {
  if (req.system === STRUCTURE_SYSTEM) return "structure";
  if (req.system === TRANSCRIBE_SYSTEM) return "transcribe";
  if (req.system === TIEBREAK_SYSTEM) return "tiebreak";
  throw new Error("unknown prompt");
}

export function fakeProvider(handler: (req: CompleteRequest, role: Call["role"]) => CompleteResult | Promise<CompleteResult>, calls: Call[] = []): Provider {
  return {
    async complete(req) {
      const role = roleOf(req);
      calls.push({ req, role });
      return handler(req, role);
    },
  };
}

export const ok = (json: unknown, model: string): CompleteResult => ({ ok: true, json, model });

export const goodStructure = {
  1: {
    annotations: [
      {
        cluster_ids: ["p1c1", "p1c2", "p1c3"],
        kind: "strike",
        intent: "replace",
        block_id: "b2",
        quote: "on every write",
        note_cluster_ids: ["p1c3"],
        confidence: "high",
      },
      {
        cluster_ids: ["p1c4"],
        kind: "underline",
        intent: "emphasize",
        block_id: "b3",
        quote: "cache.get(user_id)",
        note_cluster_ids: [],
        confidence: "high",
      },
    ],
  },
  2: {
    annotations: [
      { cluster_ids: ["p2c1"], kind: "margin_note", intent: "question", block_id: "b4", quote: "", note_cluster_ids: ["p2c1"], confidence: "medium" },
    ],
  },
} as Record<number, unknown>;

export interface Harness {
  input: InterpretInput;
  crops: CropRequest[];
  calls: Call[];
}

export function makeInput(models: Partial<ModelsConfig> = {}, over: Partial<InterpretInput> = {}): Harness {
  const crops: CropRequest[] = [];
  const calls: Call[] = [];
  const input: InterpretInput = {
    item: { id: "itm_1", docId: "a1b2c3", title: "Cache invalidation plan", kind: "plan", profile: "review", revision: 2, context: { pr: 12 } },
    reviewId: "rev_1",
    doneVia: "done_box",
    layout,
    regions,
    models: {
      anthropicApiKey: "test-anthropic",
      geminiApiKey: "test-gemini",
      transcribers: ["claude-haiku-5-5", "gemini-3.1-flash-lite"],
      tiebreak: "claude-sonnet-5-5",
      structure: "claude-sonnet-5-5",
      ...models,
    },
    now: new Date("2026-11-29T10:00:00Z"),
    loadOverview: async (page) => enc.encode(`overview-${page}`),
    makeCrops: async (c) => {
      crops.push(...c);
    },
    loadCrop: async (name) => {
      if (!crops.some((c) => c.name === name)) throw new Error(`crop ${name} was never requested`);
      return enc.encode(name);
    },
    ...over,
  };
  return { input, crops, calls };
}

/** One fake world for every model: answers depend on the model and on which image it was shown. */
export function world(req: CompleteRequest, role: Call["role"]): CompleteResult {
  const img = imageName(req);
  if (role === "structure") return ok(goodStructure[Number(img.replace("overview-", ""))], req.model);
  if (role === "tiebreak") return ok({ text: "is a week enough?" }, req.model);
  const haiku = req.model.startsWith("claude");
  const readings: Record<string, [string | null, string | null | "refuse"]> = {
    "a1-note.png": ["Only on schema change", "only on schema change."],
    "a3-note.png": ["is a week enough?", "is 1 week enough?"],
    "field-ans1.png": ["Revert the flag, then purge get_user keys", "refuse"],
  };
  const pair = readings[img];
  if (!pair) throw new Error(`unexpected crop ${img}`);
  const r = haiku ? pair[0] : pair[1];
  if (r === "refuse") return { ok: false, reason: "refusal" };
  return ok({ text: r, alternatives: [] }, req.model);
}

export function fakeResolver(
  calls: Call[],
  handler: (req: CompleteRequest, role: Call["role"]) => CompleteResult | Promise<CompleteResult> = world,
) {
  return (m: ModelsConfig) => (id: string) => {
    const key = id.startsWith("claude-") ? m.anthropicApiKey : id.startsWith("gemini-") ? m.geminiApiKey : undefined;
    return key ? fakeProvider(handler, calls) : null;
  };
}
