import { describe, expect, it } from "vitest";
import { Review, type LayoutMap } from "@inkloop/core";
import { createBuildReview } from "../src/build.ts";
import { cleanLatex, latexKey, mathReadingKey, splitMath } from "../src/math.ts";
import { TRANSCRIBE_USER, TRANSCRIBE_USER_MATH } from "../src/prompts.ts";
import { renderNotes, renderPrComment, renderSummary } from "../src/render.ts";
import { agreementKey, combineReadings, readingKey, transcribeImage, type ModelRef } from "../src/transcribe.ts";
import type { CompleteRequest, CompleteResult } from "../src/providers/types.ts";
import { limiter } from "../src/util.ts";
import { type Call, fakeProvider, fakeResolver, imageName, layout, makeInput, ok, world } from "./fixtures.ts";

const run = limiter(4);
const png = new Uint8Array([1, 2, 3]);

function userText(req: CompleteRequest): string {
  const t = req.user.find((p) => p.type === "text");
  return t && t.type === "text" ? t.text : "";
}

describe("latexKey: the same formula written differently agrees", () => {
  const same: [string, string][] = [
    ["x^{2}", "x^2"],
    ["\\frac{1}{2}", "\\dfrac12"],
    ["\\frac{\\sin\\theta}{\\cos\\theta}", "\\tfrac{\\sin \\theta}{\\cos \\theta}"],
    ["x_i^2", "x^2_i"],
    ["x_{ij}^{n+1}", "x^{n+1}_{ij}"],
    ["\\left( a + b \\right)^2", "(a+b)^2"],
    ["a \\le b", "a\\leq b"],
    ["\\theta + \\pi", "θ + π"],
    ["\\sin^2\\theta+\\cos^2\\theta=1", "\\sin^2 \\theta + \\cos^2 \\theta = 1"],
    ["\\int_0^1 f(x)\\,dx", "\\int_0^1 f(x) dx"],
    ["90^\\circ", "90°"],
    ["\\big( x \\big)", "(x)"],
  ];
  for (const [a, b] of same) it(`${a}  ==  ${b}`, () => expect(latexKey(a)).toBe(latexKey(b)));
});

describe("latexKey: a different formula never agrees", () => {
  const different: [string, string][] = [
    ["x^2", "x^3"],
    ["\\sin\\theta", "\\cos\\theta"],
    ["a+b", "a-b"],
    ["(a+b)^2", "a+b^2"],
    ["\\frac{1}{2}", "\\frac{2}{1}"],
    ["x_i^2", "x_2^i"],
    ["a \\cdot b", "a \\times b"],
    ["x^{ab}", "x^ab"],
    ["\\sqrt{x+1}", "\\sqrt{x}+1"],
    ["\\sin^2\\theta + \\cos^2\\theta = 1", "\\sin^2\\theta + \\cos^2\\theta = 0"],
    ["2\\cos^2\\alpha - 1", "2\\cos^2\\alpha + 1"],
  ];
  for (const [a, b] of different) it(`${a}  !=  ${b}`, () => expect(latexKey(a)).not.toBe(latexKey(b)));
});

describe("readings with maths", () => {
  it("splits words from $...$ and $$...$$ formulas, leaving \\$ alone", () => {
    expect(splitMath("so $x = 1$ and $$y$$ cost \\$5")).toEqual([
      { math: false, value: "so " },
      { math: true, value: "x = 1" },
      { math: false, value: " and " },
      { math: true, value: "y" },
      { math: false, value: " cost \\$5" },
    ]);
  });

  it("compares the words loosely and the formulas by latexKey", () => {
    expect(mathReadingKey("So $x^{2}$ here.", readingKey)).toBe(mathReadingKey("so $x^2$ here", readingKey));
    expect(mathReadingKey("so $x^2$ here", readingKey)).not.toBe(mathReadingKey("so $x^3$ here", readingKey));
  });

  it("wraps a bare formula in $...$ and drops empty LaTeX", () => {
    expect(cleanLatex("\\frac{1}{2}")).toBe("$\\frac{1}{2}$");
    expect(cleanLatex("\\[ x \\]")).toBe("$x$");
    expect(cleanLatex("so $x$")).toBe("so $x$");
    expect(cleanLatex("  ")).toBeUndefined();
    expect(cleanLatex(null)).toBeUndefined();
  });
});

const r = (model: string, text: string | null, latex?: string) => ({ model, text, ...(latex ? { latex } : {}), alternatives: [] });

describe("combineReadings with LaTeX", () => {
  it("matching formulas are not enough when the plain readings differ", async () => {
    const t = await combineReadings(
      [r("a", "sin^2 θ + cos^2 θ = 1", "$\\sin^{2}\\theta + \\cos^{2}\\theta = 1$"), r("b", "sin^2θ + cos^2θ = 1", "$\\sin^2 \\theta+\\cos^2 \\theta=1$")],
      undefined,
    );
    // The plain readings differ only in spacing; the formulas only in braces and spacing.
    expect(readingKey("sin^2 θ + cos^2 θ = 1")).not.toBe(readingKey("sin^2θ + cos^2θ = 1"));
    expect(t.confidence).toBe("low");
  });

  it("agreement needs the words and the formula to agree", async () => {
    const agree = await combineReadings([r("a", "x = 1/2", "$x = \\frac{1}{2}$"), r("b", "x = 1/2", "$x=\\dfrac12$")], undefined);
    expect(agree).toEqual({ text: "x = 1/2", latex: "$x = \\frac{1}{2}$", confidence: "high", source: "models:agree", alternatives: [] });

    const differ = await combineReadings([r("a", "x = 1/2", "$x = \\frac{1}{2}$"), r("b", "x = 1/2", "$x = \\frac{2}{1}$")], undefined);
    expect(differ).toMatchObject({ confidence: "low", source: "models:disagree", latex: "$x = \\frac{1}{2}$", alternatives: ["$x = \\frac{2}{1}$"] });
  });

  it("one model giving LaTeX and the other none is a disagreement, not a confident formula", async () => {
    const t = await combineReadings([r("a", "x^2", "$x^2$"), r("b", "x^2")], undefined);
    expect(agreementKey({ text: "x^2", latex: "$x^2$" })).not.toBe(agreementKey({ text: "x^2" }));
    expect(t.confidence).toBe("low");
  });

  it("the tiebreak decides the formula too, at medium, keeping the losing LaTeX as an alternative", async () => {
    let shown = "";
    const t = await combineReadings([r("a", "x = 1/2", "$x = \\frac{1}{2}$"), r("b", "x = 1/2", "$x = \\frac{1}{3}$")], async (rs) => {
      shown = rs.map((x) => x.latex).join(" | ");
      return { text: "x = 1/2", latex: "$x = \\frac12$", model: "claude-sonnet-5-5" };
    });
    expect(shown).toBe("$x = \\frac{1}{2}$ | $x = \\frac{1}{3}$");
    expect(t).toEqual({ text: "x = 1/2", latex: "$x = \\frac12$", confidence: "medium", source: "models:tiebreak", alternatives: ["$x = \\frac{1}{3}$"] });
  });

  it("a single model's formula is medium at best", async () => {
    expect(await combineReadings([r("m", "x^2", "x^2")], undefined)).toEqual({
      text: "x^2",
      latex: "$x^2$",
      confidence: "medium",
      source: "model:m",
      alternatives: [],
    });
  });

  it("illegible writing never carries a formula", async () => {
    const t = await combineReadings([r("a", null, "$x$"), r("b", null, "$y$")], undefined);
    expect(t).toEqual({ text: null, confidence: "high", source: "models:agree", alternatives: [] });
    const tb = await combineReadings([r("a", "x", "$x$"), r("b", "y", "$y$")], async () => ({ text: null, latex: "$z$", model: "t" }));
    expect(tb.text).toBeNull();
    expect(tb.latex).toBeUndefined();
  });
});

describe("transcribeImage with maths", () => {
  const model = (id: string, answer: unknown, calls: Call[] = []): ModelRef => ({ id, provider: fakeProvider(() => ok(answer, id), calls) });

  it("reads LaTeX from the response and asks the tiebreak with both formulas", async () => {
    const calls: Call[] = [];
    const tiebreak = { id: "claude-sonnet-5-5", provider: fakeProvider(() => ok({ text: "x^2", latex: "x^2" }, "claude-sonnet-5-5"), calls) };
    const t = await transcribeImage(
      png,
      {
        transcribers: [model("a", { text: "x^2", latex: "$x^2$", alternatives: [] }), model("b", { text: "x^2", latex: "$x_2$", alternatives: [] })],
        tiebreak,
      },
      run,
    );
    expect(userText(calls[0]!.req)).toContain('Reading A: "x^2", as LaTeX: "$x^2$"');
    expect(userText(calls[0]!.req)).toContain('Reading B: "x^2", as LaTeX: "$x_2$"');
    expect(t).toMatchObject({ text: "x^2", latex: "$x^2$", confidence: "medium", source: "models:tiebreak" });
  });

  it("an answer without a latex key (older fake or model) is a plain reading", async () => {
    const t = await transcribeImage(png, { transcribers: [model("a", { text: "ok", alternatives: [] })] }, run);
    expect(t.latex).toBeUndefined();
  });

  it("the maths hint changes only the user message", async () => {
    const calls: Call[] = [];
    await transcribeImage(png, { transcribers: [model("a", { text: "x", latex: null, alternatives: [] }, calls)] }, run, undefined, { math: true });
    await transcribeImage(png, { transcribers: [model("a", { text: "x", latex: null, alternatives: [] }, calls)] }, run);
    expect(userText(calls[0]!.req)).toBe(TRANSCRIBE_USER_MATH);
    expect(userText(calls[1]!.req)).toBe(TRANSCRIBE_USER);
    expect(calls[0]!.req.system).toBe(calls[1]!.req.system);
  });
});

describe("a review with handwritten maths", () => {
  const mathLayout: LayoutMap = { ...layout, fields: layout.fields.map((f) => (f.id === "ans1" ? { ...f, math: true, label: "Simplify (x+1)^2" } : f)) };

  function mathWorld(req: CompleteRequest, role: Call["role"]): CompleteResult {
    if (role === "transcribe" && imageName(req) === "field-ans1.png") {
      return ok({ text: "x^2 + 2x + 1", latex: "$x^{2} + 2x + 1$", alternatives: [] }, req.model);
    }
    if (role === "transcribe" && imageName(req) === "a1-note.png") {
      return ok({ text: "only if n ≤ 10", latex: "only if $n \\le 10$", alternatives: [] }, req.model);
    }
    return world(req, role);
  }

  async function build() {
    const h = makeInput({}, { layout: mathLayout });
    const out = await createBuildReview({ resolveProvider: fakeResolver(h.calls, mathWorld) })(h.input);
    return { ...out, calls: h.calls };
  }

  it("carries the answer box's maths hint to the prompt and the LaTeX into a valid review", async () => {
    const { review, calls } = await build();
    expect(() => Review.parse(review)).not.toThrow();
    const ansCalls = calls.filter((c) => c.role === "transcribe" && imageName(c.req) === "field-ans1.png");
    expect(ansCalls.length).toBe(2);
    for (const c of ansCalls) expect(userText(c.req)).toBe(TRANSCRIBE_USER_MATH);
    const noteCall = calls.find((c) => c.role === "transcribe" && imageName(c.req) === "a1-note.png")!;
    expect(userText(noteCall.req)).toBe(TRANSCRIBE_USER);

    const ans = review.fields.find((f) => f.field_id === "ans1")!;
    expect(ans.answer).toMatchObject({ text: "x^2 + 2x + 1", latex: "$x^{2} + 2x + 1$", confidence: "high", source: "models:agree" });
    expect(review.annotations[0]!.note).toMatchObject({ latex: "only if $n \\le 10$", confidence: "high" });
  });

  it("shows the LaTeX with its confidence and the crop in summary.md, the PR comment and notes.md", async () => {
    const { review } = await build();
    const summary = renderSummary(review, { layout: mathLayout });
    expect(summary).toContain('   As LaTeX: "only if $n \\le 10$"');
    expect(summary).toContain('Simplify (x+1)^2 (p2): "x^2 + 2x + 1", as LaTeX "$x^{2} + 2x + 1$", crop field-ans1.png');
    expect(summary).toContain("LaTeX is a model's reading of handwritten maths");

    const pr = renderPrComment(review, { layout: mathLayout });
    expect(pr).toContain("**As LaTeX:** `only if $n \\le 10$`");
    expect(pr).toContain("check it against the crop");

    const notes = renderNotes(review, { layout: mathLayout });
    expect(notes).toContain("LaTeX: `only if $n \\le 10$`");
    expect(notes).toContain("(LaTeX: `$x^{2} + 2x + 1$`)");
  });

  it("says the confidence next to a formula that is not high", async () => {
    const { review } = await build();
    const r2 = structuredClone(review);
    r2.annotations[0]!.note = { text: "x^2", latex: "$x^2$", confidence: "medium", source: "models:tiebreak", alternatives: ["$x_2$"] };
    const summary = renderSummary(r2, { layout: mathLayout });
    expect(summary).toContain('   As LaTeX: "$x^2$" (medium confidence)');
  });

  it("a review without maths says nothing about LaTeX", async () => {
    const h = makeInput();
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    expect(renderSummary(review)).not.toContain("LaTeX");
    expect(renderNotes(review)).not.toContain("LaTeX");
  });
});
