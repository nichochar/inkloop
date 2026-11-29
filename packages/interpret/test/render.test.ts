import { describe, expect, it } from "vitest";
import type { Annotation, LayoutMap, Review } from "@inkloop/core";
import { createBuildReview } from "../src/build.ts";
import { codeSpan, renderNotes, renderPrComment, renderSummary } from "../src/render.ts";
import { ambiguousContext } from "../src/quote.ts";
import { fakeResolver, layout, makeInput } from "./fixtures.ts";

const layoutWithPdf: LayoutMap = {
  ...layout,
  blocks: [...layout.blocks, { id: "pg2", page: 2, y0: 200, y1: 600, type: "page", text: "" }],
};

async function sampleReview(): Promise<Review> {
  const h = makeInput();
  return (await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input)).review;
}

/** The sample review plus the awkward cases: an unverified quote, an unreadable note, a low-confidence reading, a placed PDF page. */
async function awkwardReview(): Promise<Review> {
  const r = structuredClone(await sampleReview());
  const [a1, a2, a3] = r.annotations;
  a2!.target.quote = "cache.fetch(user_id)";
  a2!.target.quote_verified = false;
  a2!.confidence = "medium";
  a3!.note = { text: null, confidence: "high", source: "models:agree", alternatives: [] };
  a1!.note = { text: "Only on schema\nchange", confidence: "low", source: "models:disagree", alternatives: ["Only on scheme change"] };
  r.annotations.push({
    id: "a4",
    kind: "highlight",
    intent: "emphasize",
    confidence: "medium",
    source: "model:claude-sonnet-5-5",
    target: { page: 2, block_id: "pg2", quote: "net revenue rose 4%", quote_verified: false, region_pt: { x: 60, y: 300, w: 120, h: 12 } },
    cluster_ids: ["p2c9"],
    crop: "a4.png",
  });
  r.annotations.push({
    id: "a5",
    kind: "bracket",
    intent: "comment",
    confidence: "high",
    source: "model:claude-sonnet-5-5",
    target: { page: 2, block_id: "b4", source_lines: { start_line: 13, end_line: 15 }, quote_verified: false, region_pt: { x: 30, y: 40, w: 6, h: 60 } },
    note: { text: "rollout <= 1 wk *max*", confidence: "high", source: "models:agree", alternatives: [] },
    cluster_ids: ["p2c8"],
    crop: "a5.png",
  });
  return r;
}

describe("rendering", () => {
  it("summary.md for an agent", async () => {
    await expect(renderSummary(await sampleReview(), { layout })).toMatchFileSnapshot("__snapshots__/summary.md");
  });

  it("summary.md with uncertain and unreadable content", async () => {
    const md = renderSummary(await awkwardReview(), { layout: layoutWithPdf });
    await expect(md).toMatchFileSnapshot("__snapshots__/summary-awkward.md");
    expect(md).toContain('Marked: "cache.fetch(user_id)" (not found in the printed text; check the crop)');
    expect(md).toContain("Note: unreadable, see crop");
    expect(md).toContain('(read from the page image, not checked against text)');
    // Agents get identifiers and symbols unescaped.
    expect(md).toContain('"rollout <= 1 wk *max*"');
  });

  it("PR comment, with crop links", async () => {
    const md = renderPrComment(await awkwardReview(), { layout: layoutWithPdf, cropUrl: (n) => `https://hub.example/files/rev_1/crops/${n}?sig=x` });
    await expect(md).toMatchFileSnapshot("__snapshots__/pr-comment.md");
    expect(md).toContain("`rollout <= 1 wk *max*`");
    expect(md.startsWith("<!-- inkloop:review rev_1 -->")).toBe(true);
  });

  it("PR comment without URLs names the crop files", async () => {
    const md = renderPrComment(await sampleReview());
    expect(md).toContain("crop `a1.png`");
    expect(md).not.toContain("](");
  });

  it("notes.md for the reader", async () => {
    const r = await awkwardReview();
    r.doc.profile = "read";
    const md = renderNotes(r, { layout: layoutWithPdf });
    await expect(md).toMatchFileSnapshot("__snapshots__/notes.md");
    expect(md).not.toMatch(/model|crop|confidence|cluster/i);
    // A bracket with no quote stands for the whole paragraph.
    expect(md).toContain("> Rollout happens in two stages over a week.");
  });

  it("summary for a review built without models explains why notes are missing", async () => {
    const h = makeInput({ anthropicApiKey: undefined, geminiApiKey: undefined });
    const { summaryMd } = await createBuildReview({ resolveProvider: fakeResolver(h.calls) })(h.input);
    await expect(summaryMd).toMatchFileSnapshot("__snapshots__/summary-no-models.md");
    expect(summaryMd).toContain("not transcribed (no handwriting model configured)");
  });

  it("the headline says how many notes two models actually read", async () => {
    const md = renderSummary(await sampleReview(), { layout });
    // a1 agreed, a3 went to the tiebreak, the answer box was read by Haiku alone (Gemini refused).
    expect(md).toContain("Two models read 2 of 3 handwritten notes; 1 was read by one model only because the other gave no answer.");
    expect(md).not.toContain("two models read each note");
  });

  it("an unverified quote in a text block without source lines was checked and not found", async () => {
    const r = await sampleReview();
    const htmlLayout: LayoutMap = {
      ...layout,
      blocks: [...layout.blocks, { id: "h1", page: 1, y0: 300, y1: 340, type: "paragraph", text: "An article paragraph from HTML." }],
    };
    const a: Annotation = {
      ...r.annotations[0]!,
      target: { page: 1, block_id: "h1", quote: "a sentence that is not there", quote_verified: false, region_pt: { x: 40, y: 300, w: 80, h: 6 } },
    };
    const md = renderSummary({ ...r, annotations: [a] }, { layout: htmlLayout });
    expect(md).toContain("(not found in the printed text; check the crop)");
    expect(md).not.toContain("page image");
    expect(renderNotes({ ...r, annotations: [a] }, { layout: htmlLayout })).toContain("_(approximate)_");
  });

  it("a quote that repeats in its block says so instead of giving context", async () => {
    const r = structuredClone(await sampleReview());
    r.annotations[1]!.target.context = ambiguousContext(3);
    expect(renderSummary(r, { layout })).toContain("Where: these words appear 3 times in the block; the crop shows which one was marked");
    expect(renderPrComment(r, { layout })).toContain("these words appear 3 times in the block");
  });
});

/** Removes code spans the way CommonMark finds them, leaving the text GitHub would autolink or parse. */
function outsideCodeSpans(md: string): string {
  let out = "";
  let i = 0;
  while (i < md.length) {
    if (md[i] !== "`") {
      out += md[i++];
      continue;
    }
    let n = 0;
    while (md[i + n] === "`") n++;
    const fence = "`".repeat(n);
    let j = md.indexOf(fence, i + n);
    while (j >= 0 && (md[j + n] === "`" || md[j - 1] === "`")) j = md.indexOf(fence, j + 1);
    if (j < 0) {
      out += fence;
      i += n;
    } else {
      i = j + n;
    }
  }
  return out;
}

describe("untrusted text in rendered markdown", () => {
  const hostile = "ask @alice and @org/team re #123, see https://evil.example/x and deadbeefcafe1234 `x` ``` --> | <b>hi</b>\r# Pwned\r- [x] approved";

  async function hostileReview(): Promise<Review> {
    const r = structuredClone(await sampleReview());
    r.annotations[0]!.note = { text: hostile, confidence: "high", source: "models:agree", alternatives: ["@bob #7"] };
    r.annotations[0]!.target.quote = "fix in abc1234 per @carol";
    r.fields[3]!.answer = { text: "```\n# heading\n```", confidence: "high", source: "models:agree", alternatives: [] };
    return r;
  }

  it("code spans can hold any backticks", () => {
    expect(codeSpan("a `` b")).toBe("```a `` b```");
    expect(codeSpan("`x`")).toBe("`` `x` ``");
    expect(codeSpan("line\nbreak")).toBe("`line break`");
  });

  it("the PR comment cannot mention, link or restructure", async () => {
    const md = renderPrComment(await hostileReview(), { layout });
    const bare = outsideCodeSpans(md);
    for (const bad of ["@alice", "@org/team", "#123", "@bob", "#7", "@carol", "https://evil", "deadbeefcafe1234", "abc1234", "<b>"]) {
      expect(bare).not.toContain(bad);
    }
    expect(md.match(/-->/g)).toHaveLength(2);
    expect(md.split("\n")[0]).toBe("<!-- inkloop:review rev_1 -->");
    expect(md).not.toMatch(/^(# Pwned|- \[x\] approved|```|# heading)/m);
  });

  it("printed labels and titles in the PR comment stay readable but inert", async () => {
    const r = await sampleReview();
    r.doc.title = "Plan for @alice (#42)";
    r.fields[0]!.label = "Ping @team about GH-9 at www.example.com";
    const md = renderPrComment(r);
    expect(md).toContain("### Handwritten review: Plan for @\u200Balice (#\u200B42)");
    expect(md).not.toMatch(/@team|GH-9|www\.example/);
  });

  it("the agent summary keeps the words literal but on one line", async () => {
    const md = renderSummary(await hostileReview(), { layout });
    expect(md).toContain("ask @alice and @org/team re #123");
    expect(md).not.toMatch(/^(# Pwned|- \[x\] approved|```|# heading)/m);
    expect(md.match(/^# /gm)).toHaveLength(1);
  });

  it("the reader's notes cannot gain headings, lists or fences", async () => {
    const r = await hostileReview();
    r.annotations[2]!.note = { text: "# Not a heading", confidence: "high", source: "models:agree", alternatives: [] };
    r.annotations[1]!.note = { text: "1. not a list", confidence: "high", source: "models:agree", alternatives: [] };
    const md = renderNotes(r, { layout });
    expect(md).toContain("\\# Not a heading");
    expect(md).toContain("1\\. not a list");
    expect(md).not.toMatch(/^(# Not|1\. not|# Pwned|- \[x\] approved|```)/m);
    expect(md.match(/^# /gm)).toHaveLength(1);
  });
});
