import { describe, expect, it } from "vitest";
import { Review } from "@inkloop/core";
import { createBuildReview } from "../src/build.ts";
import type { CompleteRequest, CompleteResult } from "../src/providers/types.ts";
import type { Call } from "./fixtures.ts";
import { fakeResolver, imageName, makeInput, ok, world } from "./fixtures.ts";

describe("buildReview", () => {
  it("builds a schema-valid two-model review with ids in reading order", async () => {
    const h = makeInput();
    const { review, summaryMd, notesMd } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(() => Review.parse(review)).not.toThrow();
    expect(review.summary_markdown).toBe(summaryMd);
    expect(notesMd).toContain("## Page 1");

    expect(review.generator).toEqual({
      mode: "two-model",
      models: ["claude-haiku-5-5", "gemini-3.1-flash-lite", "claude-sonnet-5-5"],
      version: "interpret/1",
    });
    expect(review.annotations.map((a) => [a.id, a.kind, a.cluster_ids])).toEqual([
      ["a1", "strike", ["p1c1", "p1c2", "p1c3"]],
      ["a2", "underline", ["p1c4"]],
      ["a3", "margin_note", ["p2c1"]],
    ]);

    const [a1, a2, a3] = review.annotations;
    expect(a1!.target).toMatchObject({ page: 1, block_id: "b2", source_lines: { start_line: 3, end_line: 6 }, quote: "on every write", quote_verified: true });
    expect(a1!.note).toEqual({ text: "Only on schema change", confidence: "high", source: "models:agree", alternatives: [] });
    expect(a1!.crop).toBe("a1.png");
    expect(a1!.target.region_pt).toEqual({ x: 120, y: 70, w: 330, h: 30 });
    expect(a2!.note).toBeUndefined();
    expect(a2!.target).toMatchObject({ quote: "cache.get(user_id)", quote_verified: true });
    expect(a3!.note).toMatchObject({ text: "is a week enough?", confidence: "medium", source: "models:tiebreak", alternatives: ["is 1 week enough?"] });

    expect(review.unclassified).toEqual([
      { cluster_id: "p1c5", page: 1, region_pt: expect.objectContaining({ x: expect.closeTo(300), y: expect.closeTo(300) }), crop: "ink-p1c5.png" },
    ]);
    expect(review.context).toEqual({ pr: 12 });
    expect(review.artifacts.crops).toEqual(h.crops.map((c) => c.name));
    expect(review.artifacts.crops).toEqual(
      expect.arrayContaining(["a1.png", "a1-note.png", "a2.png", "a3.png", "a3-note.png", "ink-p1c5.png", "field-cb3.png", "field-ans1.png"]),
    );
  });

  it("crops are padded, inside the page, and the annotation crop spans the page width", async () => {
    const h = makeInput();
    await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    for (const c of h.crops) {
      expect(c.rect_px.x).toBeGreaterThanOrEqual(0);
      expect(c.rect_px.y).toBeGreaterThanOrEqual(0);
      expect(c.rect_px.x + c.rect_px.w).toBeLessThanOrEqual(1920);
      expect(c.rect_px.y + c.rect_px.h).toBeLessThanOrEqual(2560);
      expect(Number.isInteger(c.rect_px.x) && Number.isInteger(c.rect_px.w)).toBe(true);
    }
    const a1 = h.crops.find((c) => c.name === "a1.png")!;
    expect(a1.rect_px.x).toBe(0);
    expect(a1.rect_px.w).toBe(1920);
    const note = h.crops.find((c) => c.name === "a1-note.png")!;
    expect(note.rect_px.x).toBeLessThan(360 * (1920 / 460.8));
    expect(note.rect_px.w).toBeLessThan(1920 / 2);
  });

  it("reads form fields from geometry and transcribes inked answer boxes", async () => {
    const h = makeInput();
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(review.fields).toEqual([
      { field_id: "cb1", kind: "checkbox", label: "Ship behind a flag", page: 2, state: "marked" },
      { field_id: "cb2", kind: "checkbox", label: "Write the migration", page: 2, state: "empty" },
      { field_id: "cb3", kind: "checkbox", label: "Tell the on-call team", page: 2, state: "ambiguous", crop: "field-cb3.png" },
      {
        field_id: "ans1",
        kind: "answer",
        label: "What is the rollback plan?",
        page: 2,
        state: "marked",
        crop: "field-ans1.png",
        // Gemini refused twice: Haiku alone, so medium.
        answer: { text: "Revert the flag, then purge get_user keys", confidence: "medium", source: "model:claude-haiku-5-5", alternatives: [] },
      },
      { field_id: "ans2", kind: "answer", label: "Anything else?", page: 2, state: "empty" },
      { field_id: "done-p2", kind: "done", label: "Done", page: 2, state: "marked" },
    ]);
    // The ambiguous checkbox is cropped but not sent to a model.
    expect(h.calls.filter((c) => imageName(c.req) === "field-cb3.png")).toEqual([]);
  });

  it("runs single-model with one key and says so", async () => {
    const h = makeInput({ geminiApiKey: undefined });
    const { review, summaryMd } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(review.generator.mode).toBe("single-model");
    expect(review.generator.models).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(review.annotations[0]!.note).toMatchObject({ confidence: "medium", source: "model:claude-haiku-5-5" });
    expect(h.calls.some((c) => c.role === "tiebreak")).toBe(false);
    expect(summaryMd).toContain("One model read 3 of 3 handwritten notes (single-model setup).");
  });

  it("with no keys, groups by geometry only and transcribes nothing", async () => {
    const h = makeInput({ anthropicApiKey: undefined, geminiApiKey: undefined });
    let loaded = 0;
    h.input.loadCrop = async () => {
      loaded++;
      return new Uint8Array();
    };
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(h.calls).toEqual([]);
    expect(loaded).toBe(0);
    expect(review.generator).toMatchObject({ mode: "none", models: [] });
    expect(review.annotations).toHaveLength(6);
    expect(review.unclassified).toEqual([]);
    const notes = review.annotations.filter((a) => a.kind === "margin_note");
    expect(notes.map((a) => a.cluster_ids[0])).toEqual(["p1c3", "p2c1"]);
    expect(notes.every((a) => a.note?.text === null && a.note.source === "none" && a.note.confidence === "low")).toBe(true);
    expect(review.annotations.every((a) => a.confidence === "low" && a.source === "geometry")).toBe(true);
    expect(review.fields.find((f) => f.field_id === "ans1")!.answer).toMatchObject({ text: null, source: "none" });
  });

  it("keeps every cluster when the structure model fails on a page", async () => {
    const h = makeInput();
    const handler = (req: CompleteRequest, role: Call["role"]): CompleteResult => {
      if (role === "structure" && imageName(req) === "overview-1") return { ok: false, reason: "api_error", detail: "HTTP 500" };
      if (role === "transcribe") return ok({ text: "x", alternatives: [] }, req.model);
      return world(req, role);
    };
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls, handler) })(h.input);
    const p1 = review.annotations.filter((a) => a.target.page === 1);
    expect(p1.flatMap((a) => a.cluster_ids).sort()).toEqual(["p1c1", "p1c2", "p1c3", "p1c4", "p1c5"]);
    expect(p1.every((a) => a.source === "geometry" && a.intent === "comment")).toBe(true);
    expect(review.annotations.find((a) => a.target.page === 2)!.source).toBe("model:claude-sonnet-5-5");
    expect(h.calls.filter((c) => c.role === "structure" && imageName(c.req) === "overview-1")).toHaveLength(2);
  });

  it("falls back to geometry when the overview image cannot be loaded", async () => {
    const h = makeInput({}, { loadOverview: async () => Promise.reject(new Error("missing")) });
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls, (req, role) => (role === "transcribe" ? ok({ text: "x", alternatives: [] }, req.model) : world(req, role))) })(h.input);
    expect(review.annotations).toHaveLength(6);
    expect(h.calls.some((c) => c.role === "structure")).toBe(false);
  });

  it("produces a valid empty review when there is no ink", async () => {
    const h = makeInput();
    h.input.regions = { ...h.input.regions, status: "empty", clusters: [], fields: [], pages_with_ink: [], done: false };
    let cropCalls = 0;
    h.input.makeCrops = async () => {
      cropCalls++;
    };
    const { review, notesMd } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(Review.parse(review).annotations).toEqual([]);
    expect(cropCalls).toBe(0);
    expect(notesMd).toContain("No highlights or notes.");
  });

  it("limits concurrent model calls", async () => {
    const h = makeInput();
    let active = 0;
    let peak = 0;
    const handler = async (req: CompleteRequest, role: Call["role"]) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return world(req, role);
    };
    await createBuildReview({ resolveProvider: fakeResolver(h.calls, handler), concurrency: 2 })(h.input);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("says in the summary when a provider had to drop its tuning fields", async () => {
    const h = makeInput();
    const handler = (req: CompleteRequest, role: Call["role"]): CompleteResult => {
      const r = world(req, role);
      return r.ok && req.model.startsWith("gemini") ? { ...r, degraded: "media resolution and thinking level were rejected by the API and left out" } : r;
    };
    const { summaryMd } = await createBuildReview({ resolveProvider: fakeResolver(h.calls, handler) })(h.input);
    expect(summaryMd).toContain(
      "Run note: gemini-3.1-flash-lite: media resolution and thinking level were rejected by the API and left out.",
    );
    expect(summaryMd.match(/Run note:/g)).toHaveLength(1);
  });
});
