import { describe, expect, it } from "vitest";
import { formatReport, isOverCorrection, levenshtein, scoreBakeoff, scoreModel, scorePair, type Sample } from "../scripts/score.ts";

const text = (t: string) => ({ kind: "text" as const, text: t });
const NULL = { kind: "null" as const };
const failed = { kind: "failed" as const, reason: "refusal" };

const samples: Sample[] = [
  { file: "1.png", truth: "only on schema change", outcomes: { A: text("only on schema change"), B: text("only  on schema change") } },
  { file: "2.png", truth: "recieve", outcomes: { A: text("receive"), B: text("recieve") } },
  { file: "3.png", truth: "get_usr()", outcomes: { A: text("get_usr()"), B: text("get user()") } },
  { file: "4.png", truth: "pls fix", outcomes: { A: text("please fix"), B: failed } },
  { file: "5.png", truth: null, outcomes: { A: NULL, B: text("mmm") } },
  { file: "6.png", truth: "ok", outcomes: { A: text("OK"), B: text("ok.") } },
  { file: "7.png", truth: "ship", outcomes: { A: NULL, B: text("ship") } },
];

describe("bake-off scoring", () => {
  it("levenshtein counts edits by code point", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("→ a", "-> a")).toBe(2);
    expect(levenshtein("", "abc")).toBe(3);
  });

  it("flags plausible-word substitutions as over-corrections, not misreads", () => {
    expect(isOverCorrection("recieve", "receive")).toBe(true);
    expect(isOverCorrection("pls fix", "please fix")).toBe(true);
    expect(isOverCorrection("w/o cache", "without cache")).toBe(true);
    expect(isOverCorrection("asap", "as soon as possible")).toBe(true);
    expect(isOverCorrection("ship it", "skip it")).toBe(true);
    expect(isOverCorrection("ship it", "ship it")).toBe(false);
    expect(isOverCorrection("deploy", "banana")).toBe(false);
    expect(isOverCorrection("get_usr()", "get_user()")).toBe(false);
    expect(isOverCorrection("Ship", "ship")).toBe(false);
  });

  it("scores one model: CER, exact matches, over-corrections, nulls and failures", () => {
    const a = scoreModel(samples, "A");
    expect(a.samples).toBe(7);
    // Exact: 1, 3, 5 (correct abstention).
    expect(a.exact).toBe(3);
    expect(a.overCorrections).toBe(2);
    expect(a.falseNulls).toBe(1);
    expect(a).toMatchObject({ illegible: 1, abstained: 1, failures: 0 });
    // Edits: recieve/receive 2, pls fix/please fix 3, OK/ok 2, null on "ship" 4; over 21+7+9+7+2+4 = 50 chars.
    expect(a.cer).toBeCloseTo((2 + 3 + 2 + 4) / 50);

    const b = scoreModel(samples, "B");
    expect(b.failures).toBe(1);
    expect(b.exact).toBe(3);
    expect(b.abstained).toBe(0);
  });

  it("measures how often disagreement coincides with an error", () => {
    const p = scorePair(samples, "A", "B");
    // Sample 4 is skipped: B failed.
    expect(p.compared).toBe(6);
    // Disagree on 2, 3, 5, 7 (1 differs only in spacing, 6 only in case and punctuation).
    expect(p.disagreements).toBe(4);
    // Some model wrong on 2, 3, 5, 6, 7.
    expect(p.withError).toBe(5);
    expect(p.flaggedErrors).toBe(4);
    // Sample 6: both wrong ("OK", "ok."), and they agree after normalisation.
    expect(p.silentErrors).toBe(1);
  });

  it("formats a readable report", () => {
    const report = formatReport(scoreBakeoff(samples, ["A", "B"]));
    expect(report).toContain("model  samples  CER");
    expect(report).toContain("A vs B: 6 compared, 4 disagreements");
    expect(report).toContain("caught by disagreement: 4 (80.0%)");
    expect(report).toContain("both wrong the same way (not caught): 1");
  });
});
