/**
 * The running pen-annotation example (STORYBOARD.md, top), ready to drop
 * inside a <TabletPage> of the matching page. All coordinates are page px.
 * Pen strokes are scaled for pages shown at ~400-700 px wide.
 *
 *   <TabletPage page={1} width={480} device>
 *     <InkPage1 at={30} />
 *   </TabletPage>
 */
import React from "react";
import { colors } from "../theme";
import { DONE_BOX, P1, P2, P3, RUNNING } from "../pageGeometry";
import { HandNote, PenArrow, PenCircle, PenTick, PenUnderline } from "./Pen";

/** Pen width in page px (about 3 px on screen at 480 px page width). */
export const PAGE_PEN = 12;

/** Frames after `at` at which each part of InkPage1 starts. */
export const INK_P1_TIMING = { circle: 0, arrow: 26, note: 46, underline: 100, end: 130 } as const;

/**
 * Page 1: a1 = circle around "(default 90 s)" + arrow + margin note
 * "too long? try 30s"; a2 = underline under "three duplicate reviews".
 * `parts` limits what is drawn (default all).
 */
export const InkPage1: React.FC<{
  at: number;
  parts?: Array<"a1" | "a2">;
  width?: number;
  color?: string;
}> = ({ at, parts = ["a1", "a2"], width = PAGE_PEN, color = colors.pen }) => {
  const t = INK_P1_TIMING;
  return (
    <>
      {parts.includes("a1") && (
        <>
          <PenCircle {...P1.default90} pad={10} at={at + t.circle} duration={24} width={width} color={color} />
          <PenArrow from={P1.noteArrow.from} to={P1.noteArrow.to} bend={0.14} at={at + t.arrow} duration={18} width={width} color={color} head={44} />
          <HandNote x={P1.marginNote.x} y={P1.marginNote.y} text={"too long?\ntry 30s"} size={108} at={at + t.note} duration={46} color={color} rotate={-3} />
        </>
      )}
      {parts.includes("a2") &&
        P1.threeDuplicate.map((u, i) => (
          <PenUnderline key={i} x1={u.x1} x2={u.x2} y={u.y} at={at + t.underline + i * 12} duration={12} width={width} color={color} />
        ))}
    </>
  );
};

/** Page 2: tick in checkbox cb3 "Hash-based idempotency…". */
export const InkPage2: React.FC<{ at: number; width?: number; color?: string }> = ({ at, width = PAGE_PEN, color = colors.pen }) => (
  <PenTick x={P2.cb3.x} y={P2.cb3.y} size={P2.cb3.w} at={at} width={width} color={color} />
);

/** Page 3: handwritten answer in ans1; `doneAt` also ticks the Done box. */
export const InkPage3: React.FC<{ at: number; doneAt?: number; width?: number; color?: string }> = ({
  at,
  doneAt,
  width = PAGE_PEN,
  color = colors.pen,
}) => (
  <>
    <HandNote x={P3.answerText.x} y={P3.answerText.y} text={RUNNING.answer} size={112} at={at} duration={50} color={color} rotate={-1.5} />
    {doneAt !== undefined && <DoneTick at={doneAt} width={width} color={color} />}
  </>
);

/** Tick in the footer Done box (same place on every page). */
export const DoneTick: React.FC<{ at: number; width?: number; color?: string }> = ({ at, width = PAGE_PEN, color = colors.pen }) => (
  <PenTick x={DONE_BOX.x} y={DONE_BOX.y} size={DONE_BOX.w} at={at} width={width} color={color} />
);
