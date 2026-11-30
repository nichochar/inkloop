/**
 * Chapter 03 · The pipeline. The chain builds left to right with the Item
 * status track lighting up as a page token travels along it.
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { SceneFrame, buildCaptions, HandNote, PipelineDiagram, fadeIn } from "../components";
import { colors } from "../theme";
import { lines } from "../narration";

export const meta = { id: "S03", chapter: "03", title: "The pipeline" };

// Spec §2: interpret produces the review (reviewed); sinks then deliver it.
export const C = buildCaptions(lines("S03"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);

  // Each stage appears on the words that name it.
  const stageAt = [
    c0 + 42, // "A source accepts a document"
    c1 + 30, // "typeset into a tablet-shaped PDF"
    c1 + 136, // "a device transport puts it on the Manta"
    c2 + 6, // "You write on it"
    c3 + 18, // "Only an explicit Done"
    c3 + 58, // "starts interpretation"
    c3 + 100, // "Then sinks push the review out"
  ];
  const token: [number, number][] = [
    [c0 + 104, 0], // "stores it as an Item": received
    [c1 + 38, 0],
    [c1 + 58, 1], // rendered
    [stageAt[2] + 14, 1],
    [stageAt[2] + 34, 2], // delivered
    [c2 + 12, 2],
    [c2 + 30, 3], // annotating
    [stageAt[4] + 8, 3],
    [stageAt[4] + 26, 4], // done
    [stageAt[5] + 8, 4],
    [stageAt[5] + 26, 5], // reviewed
    [stageAt[6] + 8, 5],
    [stageAt[6] + 26, 6],
  ];

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      <PipelineDiagram x={0} y={140} stageAt={stageAt} statusAt={c0 + 92} token={token} gapAt={c2 + 36} />
      {/* while waiting: a quiet note under the ink stage, gone when Done is named */}
      <div style={{ opacity: 1 - fadeIn(frame, c3 + 4, 10) }}>
        <HandNote x={1110} y={280} text="waiting for Done…" size={44} at={c2 + 54} duration={30} color={colors.red} rotate={-3} />
      </div>
    </SceneFrame>
  );
};
