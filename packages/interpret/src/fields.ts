import type { CropRequest, FieldAnswer, InkRegions, LayoutMap } from "@inkloop/core";
import { rectPtToPx } from "@inkloop/core";
import { cropRect, pageBoundsPx } from "./util.ts";

export interface FieldPlan {
  /** Everything geometry knows; `answer` is filled in after transcription. */
  field: FieldAnswer;
  crop?: CropRequest;
  /** True for answer boxes with ink, which need reading. */
  transcribe: boolean;
  /** The answer box expects maths (`answer math`). */
  math?: boolean;
}

const FIELD_PAD_PX = 12;

export function fieldCropName(fieldId: string): string {
  return `field-${fieldId}.png`;
}

/**
 * Form fields come straight from hit-testing: no model decides whether a box
 * is ticked. Ambiguous boxes and inked answer boxes get a crop so a person can
 * check. Done boxes only appear when marked (or unclear); an unmarked Done box
 * says nothing.
 */
export function planFields(layout: LayoutMap, regions: InkRegions): FieldPlan[] {
  const hits = new Map(regions.fields.map((h) => [h.field_id, h]));
  const bounds = pageBoundsPx(layout);
  const plans: FieldPlan[] = [];

  for (const f of layout.fields) {
    const state = hits.get(f.id)?.state ?? "empty";
    if (f.kind === "done" && state === "empty") continue;

    const field: FieldAnswer = { field_id: f.id, kind: f.kind, label: f.label, page: f.page, state };
    // A box printed with a tick and left alone is still done; readers of the review need both facts.
    if (f.kind === "checkbox" && f.prechecked) field.prechecked = true;
    const needsCrop = state === "ambiguous" || (f.kind === "answer" && state !== "empty");
    let crop: CropRequest | undefined;
    if (needsCrop) {
      crop = { name: fieldCropName(f.id), page: f.page, rect_px: cropRect(rectPtToPx(f.rect_pt), FIELD_PAD_PX, bounds) };
      field.crop = crop.name;
    }
    plans.push({ field, crop, transcribe: f.kind === "answer" && state !== "empty", ...(f.math ? { math: true } : {}) });
  }
  return plans;
}
