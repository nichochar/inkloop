/**
 * Global timeline context: where the current scene sits in the full video.
 * Provided by the Explainer root (and by the per-scene preview compositions),
 * consumed by SceneFrame for the global progress bar.
 */
import React from "react";

export type TimelineInfo = {
  /** Frame at which the current scene starts in the full video. */
  offset: number;
  /** Total frames of the full video. */
  total: number;
  /** Start frames of every scene (for tick marks on the progress bar). */
  boundaries: number[];
};

export const TimelineContext = React.createContext<TimelineInfo | null>(null);

export const useTimeline = () => React.useContext(TimelineContext);
