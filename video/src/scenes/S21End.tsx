/**
 * Chapter 21 · End card. The wordmark, the pipeline chain once more (compact),
 * and the loop closing from sinks back to source.
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { SceneFrame, buildCaptions, PenTick, PipelineDiagram, fadeIn, slideIn } from "../components";
import { colors, fonts } from "../theme";
import { STAGES } from "../pipeline";
import { lines } from "../narration";
import { Wordmark } from "./parts/ch16to21/Wordmark";

export const meta = { id: "S21", chapter: "21", title: "End" };

/**
 * One short spoken line ("That is the loop.", ~1.2 s). A 1 s lead-in lets the
 * chain build first; the loop closes while the line is spoken, and a 1.6 s hold
 * lets the card sit (about 4.7 s in total).
 */
export const C = buildCaptions(lines("S21", [1.6]), { leadIn: 1.0, leadOut: 0.7 });

export const durationInFrames = C.durationInFrames;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const stageAt = STAGES.map((_, i) => 6 + i * 3);
  // the loop draws over ~38 frames, starting on "That is the loop."
  const loopAt = C.cue(0) - 2;
  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C} fullBleed hideLabel>
      <div style={{ position: "absolute", left: 0, right: 0, top: 120, display: "flex", justifyContent: "center" }}>
        <Wordmark size={150} at={0} loopDuration={30} />
      </div>

      <PipelineDiagram x={96} y={300} width={1728} stageAt={stageAt} compact loopAt={loopAt} />
      {/* tick the Done box just before the loop closes (box measured from a still of this layout) */}
      <PenTick x={1250} y={434} size={21} at={loopAt - 6} width={4} color={colors.pen} />

      {/* the loop's meaning (the title card's subtitle), under the curve */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 300 + 96 + 96 + 150,
          textAlign: "center",
          fontFamily: fonts.hand,
          fontWeight: 700,
          fontSize: 46,
          color: colors.pen,
          opacity: fadeIn(frame, loopAt + 30, 14),
        }}
      >
        read anything with a pen; get the ink back as something useful
      </div>

      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 820,
          textAlign: "center",
          fontFamily: fonts.mono,
          fontSize: 30,
          color: colors.inkSoft,
          ...slideIn(frame, loopAt + 44, { distance: 10 }),
        }}
      >
        source → typeset → tablet → ink → Done → interpret → sinks
      </div>
    </SceneFrame>
  );
};
