/**
 * Scoring for the handwriting bake-off. Pure functions, so they can be tested
 * without models or files.
 */
import { readingKey } from "../src/transcribe.ts";

export type Outcome = { kind: "text"; text: string } | { kind: "null" } | { kind: "failed"; reason: string };

export interface Sample {
  file: string;
  /** What was written, typed by the writer; null for deliberately illegible samples. */
  truth: string | null;
  outcomes: Record<string, Outcome>;
}

export interface ModelScore {
  model: string;
  samples: number;
  /** Character error rate over legible samples: edits / truth characters. A null or failed answer counts as deleting everything. */
  cer: number;
  exact: number;
  exactRate: number;
  /** Samples where a written token was replaced by a nearby clean word (see `isOverCorrection`). */
  overCorrections: number;
  /** "Unreadable" answers on legible samples. */
  falseNulls: number;
  /** Illegible samples answered with null, out of all illegible samples. */
  abstained: number;
  illegible: number;
  /** Refusals, truncations, timeouts, API errors. */
  failures: number;
}

export interface PairScore {
  a: string;
  b: string;
  /** Samples both models answered (text or null). */
  compared: number;
  disagreements: number;
  /** Samples where at least one of the two was wrong. */
  withError: number;
  /** Disagreements where at least one was wrong. */
  flaggedErrors: number;
  /** Both wrong with the same reading: errors disagreement cannot catch. */
  silentErrors: number;
}

/** Whitespace is not something a reader can be wrong about; everything else (case, punctuation) is. */
function canon(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length]!;
}

function isCorrect(truth: string | null, o: Outcome): boolean {
  if (o.kind === "failed") return false;
  if (truth === null) return o.kind === "null";
  return o.kind === "text" && canon(o.text) === canon(truth);
}

const WORD = /^\p{L}+$/u;

function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
}

const TRAILING = /[.,;:!?'"]+$/;

/**
 * An over-correction is the model writing a different, clean-looking word for
 * what was written: a misspelling fixed ("recieve" -> "receive"), an
 * abbreviation expanded ("pls" -> "please", "asap" -> "as soon as possible"),
 * code or symbols turned into a word ("w/o" -> "without"). Without a
 * dictionary it is approximated per aligned token: the model's token is all
 * letters and differs from the written one, and either the written token was
 * not all letters, or it is a near miss (at most a third of the letters
 * changed), or the written token is an abbreviation of it. Distant
 * substitutions count as misreads, not over-corrections.
 */
export function isOverCorrection(truth: string, predicted: string): boolean {
  const t = canon(truth).split(" ");
  const p = canon(predicted).split(" ");
  if (t.length !== p.length) {
    // More words than written, all of them clean: an expansion.
    return p.length > t.length && p.every((w) => WORD.test(w.replace(TRAILING, "")));
  }
  return t.some((tw, i) => {
    const pw = p[i]!.replace(TRAILING, "");
    const tc = tw.replace(TRAILING, "");
    if (!WORD.test(pw) || pw.length < 2 || pw.toLowerCase() === tc.toLowerCase()) return false;
    if (!WORD.test(tc)) return true;
    const pl = pw.toLowerCase();
    const tl = tc.toLowerCase();
    if (pl.length > tl.length && pl[0] === tl[0] && isSubsequence(tl, pl)) return true;
    return levenshtein(pl, tl) <= Math.max(1, Math.floor(tl.length / 3));
  });
}

export function scoreModel(samples: Sample[], model: string): ModelScore {
  let edits = 0;
  let chars = 0;
  let exact = 0;
  let over = 0;
  let falseNulls = 0;
  let abstained = 0;
  let illegible = 0;
  let failures = 0;
  let n = 0;
  for (const s of samples) {
    const o = s.outcomes[model];
    if (!o) continue;
    n++;
    if (o.kind === "failed") failures++;
    if (isCorrect(s.truth, o)) exact++;
    if (s.truth === null) {
      illegible++;
      if (o.kind === "null") abstained++;
      continue;
    }
    const truth = canon(s.truth);
    chars += Array.from(truth).length;
    if (o.kind === "text") {
      edits += levenshtein(canon(o.text), truth);
      if (isOverCorrection(truth, o.text)) over++;
    } else {
      edits += Array.from(truth).length;
      if (o.kind === "null") falseNulls++;
    }
  }
  return {
    model,
    samples: n,
    cer: chars ? edits / chars : 0,
    exact,
    exactRate: n ? exact / n : 0,
    overCorrections: over,
    falseNulls,
    abstained,
    illegible,
    failures,
  };
}

function answerKey(o: Outcome): string {
  return readingKey(o.kind === "text" ? o.text : null);
}

export function scorePair(samples: Sample[], a: string, b: string): PairScore {
  const r: PairScore = { a, b, compared: 0, disagreements: 0, withError: 0, flaggedErrors: 0, silentErrors: 0 };
  for (const s of samples) {
    const oa = s.outcomes[a];
    const ob = s.outcomes[b];
    if (!oa || !ob || oa.kind === "failed" || ob.kind === "failed") continue;
    r.compared++;
    // Agreement uses the same light normalisation as the live pipeline.
    const disagree = answerKey(oa) !== answerKey(ob);
    const wrongA = !isCorrect(s.truth, oa);
    const wrongB = !isCorrect(s.truth, ob);
    if (disagree) r.disagreements++;
    if (wrongA || wrongB) {
      r.withError++;
      if (disagree) r.flaggedErrors++;
      else if (wrongA && wrongB) r.silentErrors++;
    }
  }
  return r;
}

export function scoreBakeoff(samples: Sample[], models: string[]): { models: ModelScore[]; pairs: PairScore[] } {
  const pairs: PairScore[] = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) pairs.push(scorePair(samples, models[i]!, models[j]!));
  }
  return { models: models.map((m) => scoreModel(samples, m)), pairs };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function formatReport(result: { models: ModelScore[]; pairs: PairScore[] }): string {
  const rows = result.models.map((m) => [
    m.model,
    String(m.samples),
    pct(m.cer),
    `${pct(m.exactRate)} (${m.exact})`,
    String(m.overCorrections),
    String(m.falseNulls),
    m.illegible ? `${m.abstained}/${m.illegible}` : "-",
    String(m.failures),
  ]);
  const head = ["model", "samples", "CER", "exact", "over-corrected", "null on legible", "null on illegible", "failed"];
  const table = [head, ...rows];
  const widths = head.map((_, i) => Math.max(...table.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ");
  const out = [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)];

  for (const p of result.pairs) {
    out.push(
      "",
      `${p.a} vs ${p.b}: ${p.compared} compared, ${p.disagreements} disagreements`,
      `  errors (either model wrong): ${p.withError}; caught by disagreement: ${p.flaggedErrors}` +
        (p.withError ? ` (${pct(p.flaggedErrors / p.withError)})` : ""),
      `  disagreements that hid an error: ${p.flaggedErrors}/${p.disagreements}` +
        (p.disagreements ? ` (${pct(p.flaggedErrors / p.disagreements)})` : ""),
      `  both wrong the same way (not caught): ${p.silentErrors}`,
    );
  }
  return out.join("\n");
}
