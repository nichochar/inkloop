import type { Transcription } from "@inkloop/core";
import { type ModelAnswer, callModel } from "./call.ts";
import { TIEBREAK_SYSTEM, TRANSCRIBE_SYSTEM, TRANSCRIBE_USER, tiebreakUserText } from "./prompts.ts";
import type { Provider } from "./providers/types.ts";
import { TIEBREAK_JSON_SCHEMA, TRANSCRIBE_JSON_SCHEMA, TiebreakResponse, TranscribeResponse } from "./schemas.ts";

export interface ModelRef {
  id: string;
  provider: Provider;
}

export interface Reading {
  model: string;
  text: string | null;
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
  tiebreak: ((readings: Reading[]) => Promise<{ text: string | null; model: string } | null>) | undefined,
): Promise<Transcription> {
  if (readings.length === 0) return { text: null, confidence: "low", source: NO_ANSWER_SOURCE, alternatives: [] };

  if (readings.length === 1) {
    const r = readings[0]!;
    return {
      text: r.text,
      confidence: r.text === null ? "low" : "medium",
      source: `model:${r.model}`,
      alternatives: distinctAlternatives(r.text, r.alternatives),
    };
  }

  const first = readings[0]!;
  const allAgree = readings.every((r) => readingKey(r.text) === readingKey(first.text));
  if (allAgree) {
    return {
      text: first.text,
      confidence: "high",
      source: "models:agree",
      alternatives: distinctAlternatives(first.text, readings.flatMap((r) => r.alternatives)),
    };
  }

  const decided = tiebreak ? await tiebreak(readings) : null;
  if (decided) {
    return {
      text: decided.text,
      confidence: "medium",
      source: "models:tiebreak",
      alternatives: distinctAlternatives(decided.text, [...readings.map((r) => r.text), ...readings.flatMap((r) => r.alternatives)]),
    };
  }
  // No tiebreak available (or it failed): show the preferred model's reading, flagged as doubtful.
  return {
    text: first.text,
    confidence: "low",
    source: "models:disagree",
    alternatives: distinctAlternatives(first.text, [...readings.slice(1).map((r) => r.text), ...readings.flatMap((r) => r.alternatives)]),
  };
}

/** One model's literal reading of a crop (retried once); a failure is "no answer", never an empty reading. */
export async function readHandwriting(m: ModelRef, png: Uint8Array, notice?: (message: string) => void): Promise<ModelAnswer<Reading>> {
  const res = await callModel(
    m.provider,
    {
      model: m.id,
      system: TRANSCRIBE_SYSTEM,
      user: [
        { type: "image", png, detail: "high" },
        { type: "text", text: TRANSCRIBE_USER },
      ],
      schema: TRANSCRIBE_JSON_SCHEMA,
      maxTokens: 1024,
      reasoning: "minimal",
    },
    TranscribeResponse,
    notice,
  );
  if (!res.ok) return res;
  return { ok: true, model: res.model, value: { model: res.model, text: clean(res.value.text), alternatives: res.value.alternatives } };
}

export async function transcribeImage(
  png: Uint8Array,
  models: { transcribers: ModelRef[]; tiebreak?: ModelRef },
  run: Runner,
  notice?: (message: string) => void,
): Promise<Transcription> {
  if (models.transcribers.length === 0) return NOT_TRANSCRIBED;

  const image = { type: "image" as const, png, detail: "high" as const };
  const answers = await Promise.all(models.transcribers.map((m) => run(() => readHandwriting(m, png, notice))));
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
              user: [image, { type: "text", text: tiebreakUserText(rs.map((r) => r.text)) }],
              schema: TIEBREAK_JSON_SCHEMA,
              maxTokens: 1024,
              reasoning: "minimal",
            },
            TiebreakResponse,
            notice,
          ),
        );
        return res.ok ? { text: clean(res.value.text), model: res.model } : null;
      }
    : undefined;

  return combineReadings(readings, tiebreak);
}
