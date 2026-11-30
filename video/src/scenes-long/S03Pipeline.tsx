/**
 * Chapter 03 · The pipeline. The chain builds left to right with the Item
 * status track lighting up as a page token travels along it.
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { SceneFrame, buildCaptions, HandNote, PipelineDiagram, fadeIn } from "../components";
import { colors, fonts, type } from "../theme";

export const meta = { id: "S03", chapter: "03", title: "The pipeline" };

export const C = buildCaptions([
  { text: "One pipeline. A source accepts a document and stores it as an Item: received.", hold: 0.8 },
  { text: "It is typeset into a tablet-shaped PDF: rendered. A device transport puts it on the Manta: delivered.", hold: 1.2 },
  { text: "You write on it. The hub sees ink and marks it annotating. Nothing else happens yet.", hold: 1.5 },
  // Spec §2: interpret produces the review (reviewed); sinks then deliver it.
  { text: "Only an explicit Done starts interpretation: reviewed. Then sinks push the review out.", hold: 1.8 },
  { text: "The rest of this video walks that chain left to right, then looks at the architecture under it.", hold: 1.2 },
]);
export const durationInFrames = C.durationInFrames;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2, c3, c4] = [0, 1, 2, 3, 4].map(C.cue);
  const c1len = C.end(1) - c1;

  const stageAt = [c0 + 10, c1 + 8, c1 + Math.round(c1len * 0.5), c2 + 8, c3 + 6, c3 + 46, c3 + 96];
  const token: [number, number][] = [
    [c0 + 40, 0],
    [c1 + 26, 0],
    [c1 + 46, 1],
    [stageAt[2] + 14, 1],
    [stageAt[2] + 34, 2],
    [c2 + 22, 2],
    [c2 + 42, 3],
    [stageAt[4] + 14, 3],
    [stageAt[4] + 34, 4],
    [stageAt[5] + 12, 4],
    [stageAt[5] + 32, 5],
    [stageAt[6] + 12, 5],
    [stageAt[6] + 32, 6],
  ];

  // closing beat: a highlight sweeps the chain left to right
  const sweepStart = c4 + 30;
  const sweep = frame >= sweepStart ? Math.floor((frame - sweepStart) / 9) : -1;
  const highlight = sweep >= 0 && sweep < 7 ? sweep : undefined;
  const allActiveAt = sweepStart + 7 * 9;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      <PipelineDiagram
        x={0}
        y={140}
        stageAt={stageAt}
        statusAt={c0 + 26}
        token={token}
        gapAt={stageAt[4] + 24}
        sidesAt={c4 + 6}
        highlight={highlight}
        allActiveAt={allActiveAt}
      />
      {/* "nothing else happens yet": a quiet note under the ink stage while waiting */}
      <div style={{ opacity: 1 - fadeIn(frame, c3, 10) }}>
        <HandNote x={1110} y={280} text="waiting for Done…" size={44} at={c2 + 70} color={colors.red} rotate={-3} />
      </div>
      <div
        style={{
          position: "absolute",
          right: 0,
          top: 690,
          fontFamily: fonts.serif,
          fontStyle: "italic",
          fontSize: type.small + 2,
          color: colors.inkSoft,
          opacity: fadeIn(frame, allActiveAt + 10, 14),
        }}
      >
        chapters 04 to 12 follow this chain
      </div>
    </SceneFrame>
  );
};
