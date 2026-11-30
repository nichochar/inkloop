import { z } from "zod";
import { AnnotationKind, Confidence, Intent } from "@inkloop/core";
import type { JsonSchema } from "./providers/types.ts";

/**
 * Response schemas for each model call, twice: as JSON Schema for the
 * provider's structured-output mode, and as zod to check what came back
 * (structured output is a strong hint, not a guarantee: refusals and
 * truncations can still produce off-schema text).
 *
 * The JSON Schemas stay within what both Anthropic and Gemini accept: no
 * numeric or length constraints, `anyOf` for nullable, every object closed.
 */

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };

export const STRUCTURE_JSON_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["annotations"],
  properties: {
    annotations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["cluster_ids", "kind", "intent", "block_id", "quote", "note_cluster_ids", "confidence"],
        properties: {
          cluster_ids: { type: "array", items: { type: "string" }, description: "Every cluster id that belongs to this annotation." },
          kind: { type: "string", enum: AnnotationKind.options },
          intent: { type: "string", enum: Intent.options },
          block_id: { ...nullableString, description: "Id of the printed block the mark refers to, or null." },
          quote: { type: "string", description: "The exact printed words that were marked, or an empty string." },
          note_cluster_ids: {
            type: "array",
            items: { type: "string" },
            description: "The subset of cluster_ids that is handwritten words (the note). Empty when there is no writing.",
          },
          confidence: { type: "string", enum: Confidence.options },
        },
      },
    },
  },
};

export const StructureResponse = z.object({
  annotations: z.array(
    z.object({
      cluster_ids: z.array(z.string()),
      kind: AnnotationKind,
      intent: Intent,
      block_id: z.string().nullable(),
      quote: z.string(),
      note_cluster_ids: z.array(z.string()),
      confidence: Confidence,
    }),
  ),
});
export type StructureResponse = z.infer<typeof StructureResponse>;
export type ProposedAnnotation = StructureResponse["annotations"][number];

export const TRANSCRIBE_JSON_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text", "latex", "alternatives"],
  properties: {
    text: { ...nullableString, description: "Exactly what is written, or null when it cannot be read." },
    latex: {
      ...nullableString,
      description: "The same reading with each formula in LaTeX between $ signs, when the writing contains mathematics; otherwise null.",
    },
    alternatives: {
      type: "array",
      items: { type: "string" },
      description: "Up to two other full readings when a word is ambiguous. Usually empty.",
    },
  },
};

export const TranscribeResponse = z.object({
  text: z.string().nullable(),
  latex: z.string().nullable().default(null),
  alternatives: z.array(z.string()),
});

export const TIEBREAK_JSON_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text", "latex"],
  properties: {
    text: { ...nullableString, description: "The correct reading, or null when it cannot be read." },
    latex: {
      ...nullableString,
      description: "The correct reading with each formula in LaTeX between $ signs, when the writing contains mathematics; otherwise null.",
    },
  },
};

export const TiebreakResponse = z.object({ text: z.string().nullable(), latex: z.string().nullable().default(null) });
