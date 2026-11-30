/**
 * The 7-stage chain and the Item status track (docs/spec.md §2).
 *
 *   source -> Item (received) -> typeset (rendered) -> device transport (delivered)
 *          -> ink observed (annotating) -> Done signal (done)
 *          -> interpret (reviewed) -> sinks (deliveries)
 */
export const STAGES = [
  { id: "source", label: "source", status: "received" },
  { id: "typeset", label: "typeset", status: "rendered" },
  { id: "tablet", label: "tablet", status: "delivered" },
  { id: "ink", label: "ink", status: "annotating" },
  { id: "done", label: "Done", status: "done" },
  { id: "interpret", label: "interpret", status: "reviewed" },
  { id: "sinks", label: "sinks", status: null },
] as const;

export type StageId = (typeof STAGES)[number]["id"];

export const STATUSES = ["received", "rendered", "delivered", "annotating", "done", "reviewed"] as const;
export const SIDE_STATUSES = ["failed", "cancelled"] as const;

export const stageIndex = (id: StageId) => STAGES.findIndex((s) => s.id === id);
