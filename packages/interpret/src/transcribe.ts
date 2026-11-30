import type { Transcription } from "@inkloop/core";
import { type ModelAnswer, callModel } from "./call.ts";
import { cleanLatex, mathReadingKey } from "./math.ts";
import { TIEBREAK_SYSTEM, TRANSCRIBE_SYSTEM, TRANSCRIBE_USER, TRANSCRIBE_USER_MATH, tiebreakUserText } from "./prompts.ts";
import type { Provider } from "./providers/types.ts";
import { TIEBREAK_JSON_SCHEMA, TRANSCRIBE_JSON_SCHEMA, TiebreakResponse, TranscribeResponse } from "./schemas.ts";

export interface ModelRef {
  id: string;
  provider: Provider;
}

export interface Reading {
  model: string;
  text: string | null;
  /** The reading with its maths as LaTeX in `$...$`, when there is maths. Never present without `text`. */
  latex?: string;
  alternatives: string[];
}

export type Runner = <T>(task: () => Promise<T>) => Promise<T>;

/** Provenance for a transcription nobody attempted (no model configured). */
export const NOT_TRANSCRIBED: Transcription = { text: null, confidence: "low", source: "none", alternatives: [] };

/** Provenance when every configured model failed (refused, truncated, timed out) after a retry. */
export const NO_ANSWER_SOURCE = "models:no-answer";

const MAX_ALTERNATIVES = 3;

/** Light normalisation for deciding whether two readings agree: case, spacing, typographic quotes, trailing punctuation. */
export function readingKey(text: string | null): string {
  if (text === null) return "\u0000null";
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!?]+$/, "");
}

/**
 * Whether two readings agree: the words (`readingKey`) and, when either has
 * maths, the LaTeX (`mathReadingKey`). One model giving LaTeX and the other
 * none is a disagreement: a formula needs both models behind it to be high
 * confidence, as words do.
 */
export function agreementKey(r: Pick<Reading, "text" | "latex">): string {
  return `${readingKey(r.text)}\u0001${r.text !== null && r.latex ? mathReadingKey(r.latex, readingKey) : ""}`;
}

/** LaTeX only goes with a reading: illegible writing has no formula either. */
function withLatex(text: string | null, latex: string | null | undefined): { latex?: string } {
  const l = text === null ? undefined : cleanLatex(latex);
  return l ? { latex: l } : {};
}

/** Other LaTeX readings, as alternatives, when they differ from the chosen one. */
function latexAlternatives(chosen: string | undefined, readings: Reading[]): string[] {
  const seen = new Set([chosen ? mathReadingKey(chosen, readingKey) : ""]);
  const out: string[] = [];
  for (const r of readings) {
    if (!r.latex || r.text === null) continue;
    const k = mathReadingKey(r.latex, readingKey);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r.latex);
  }
  return out;
}

function clean(text: string | null): string | null {
  if (text === null) return null;
  const t = text.trim();
  return t === "" ? null : t;
}

function distinctAlternatives(chosen: string | null, candidates: (string | null)[]): string[] {
  const seen = new Set([readingKey(chosen)]);
  const out: string[] = [];
  for (const c of candidates) {
    const t = clean(c);
    if (t === null) continue;
    const k = readingKey(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length === MAX_ALTERNATIVES) break;
  }
  return out;
}

/**
 * Combines independent readings. Agreement after light normalisation is high
 * confidence; one reading alone is medium at best; a disagreement goes to the
 * tiebreak model and stays medium, with the losing readings kept.
 */
export async function combineReadings(
  readings: Reading[],
  tiebreak: ((readings: Reading[]) => Promise<{ text: string | null; latex?: string | null; model: string } | null>) | undefined,
): Promise<Transcription> {
  if (readings.length === 0) return { text: null, confidence: "low", source: NO_ANSWER_SOURCE, alternatives: [] };

  if (readings.length === 1) {
    const r = readings[0]!;
    return {
      text: r.text,
      ...withLatex(r.text, r.latex),
      confidence: r.text === null ? "low" : "medium",
      source: `model:${r.model}`,
      alternatives: distinctAlternatives(r.text, r.alternatives),
    };
  }

  const first = readings[0]!;
  const allAgree = readings.every((r) => agreementKey(r) === agreementKey(first));
  if (allAgree) {
    return {
      text: first.text,
      ...withLatex(first.text, first.latex),
      confidence: "high",
      source: "models:agree",
      alternatives: distinctAlternatives(first.text, readings.flatMap((r) => r.alternatives)),
    };
  }

  const decided = tiebreak ? await tiebreak(readings) : null;
  if (decided) {
    const latex = withLatex(decided.text, decided.latex);
    return {
      text: decided.text,
      ...latex,
      confidence: "medium",
      source: "models:tiebreak",
      alternatives: [
        ...distinctAlternatives(decided.text, [...readings.map((r) => r.text), ...readings.flatMap((r) => r.alternatives)]),
        ...latexAlternatives(latex.latex, readings),
      ].slice(0, MAX_ALTERNATIVES),
    };
  }
  // No tiebreak available (or it failed): show the preferred model's reading, flagged as doubtful.
  const latex = withLatex(first.text, first.latex);
  return {
    text: first.text,
    ...latex,
    confidence: "low",
    source: "models:disagree",
    alternatives: [
      ...distinctAlternatives(first.text, [...readings.slice(1).map((r) => r.text), ...readings.flatMap((r) => r.alternatives)]),
      ...latexAlternatives(latex.latex, readings),
    ].slice(0, MAX_ALTERNATIVES),
  };
}

/** One model's literal reading of a crop (retried once); a failure is "no answer", never an empty reading. */
export async function readHandwriting(
  m: ModelRef,
  png: Uint8Array,
  notice?: (message: string) => void,
  hint: TranscribeHint = {},
): Promise<ModelAnswer<Reading>> {
  const res = await callModel(
    m.provider,
    {
      model: m.id,
      system: TRANSCRIBE_SYSTEM,
      user: [
        { type: "image", png, detail: "high" },
        { type: "text", text: hint.math ? TRANSCRIBE_USER_MATH : TRANSCRIBE_USER },
      ],
      schema: TRANSCRIBE_JSON_SCHEMA,
      maxTokens: 1024,
      reasoning: "minimal",
    },
    TranscribeResponse,
    notice,
  );
  if (!res.ok) return res;
  const text = clean(res.value.text);
  return { ok: true, model: res.model, value: { model: res.model, text, ...withLatex(text, res.value.latex), alternatives: res.value.alternatives } };
}

/** What the page says about the writing to expect. */
export interface TranscribeHint {
  /** An answer box marked `answer math`. */
  math?: boolean;
}

export async function transcribeImage(
  png: Uint8Array,
  models: { transcribers: ModelRef[]; tiebreak?: ModelRef },
  run: Runner,
  notice?: (message: string) => void,
  hint: TranscribeHint = {},
): Promise<Transcription> {
  if (models.transcribers.length === 0) return NOT_TRANSCRIBED;

  const image = { type: "image" as const, png, detail: "high" as const };
  const answers = await Promise.all(models.transcribers.map((m) => run(() => readHandwriting(m, png, notice, hint))));
  const readings: Reading[] = answers.flatMap((a) => (a.ok ? [a.value] : []));

  const tb = models.tiebreak;
  const tiebreak = tb
    ? async (rs: Reading[]) => {
        const res = await run(() =>
          callModel(
            tb.provider,
            {
              model: tb.id,
              system: TIEBREAK_SYSTEM,
              user: [image, { type: "text", text: tiebreakUserText(rs) }],
              schema: TIEBREAK_JSON_SCHEMA,
              maxTokens: 1024,
              reasoning: "minimal",
            },
            TiebreakResponse,
            notice,
          ),
        );
        return res.ok ? { text: clean(res.value.text), latex: res.value.latex, model: res.model } : null;
      }
    : undefined;

  return combineReadings(readings, tiebreak);
}
