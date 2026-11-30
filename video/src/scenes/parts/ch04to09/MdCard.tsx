/**
 * Source card with explicit line numbers, continuation rows and "⋮" gaps,
 * for showing non-contiguous excerpts of the fixture markdown.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { appear, progress } from "../../../components";
import { colors, fonts, radius, type } from "../../../theme";

export type MdRow = { n?: number; text: string; gap?: boolean };

/** Highlight spec: which line numbers, from which frame, until which frame. */
export type MdHighlight = { lines: number[]; from: number; to?: number };

export const MdCard: React.FC<{
  rows: MdRow[];
  title?: string;
  at: number;
  x: number;
  y: number;
  w: number;
  size?: number;
  highlights?: MdHighlight[];
  stagger?: number;
}> = ({ rows, title, at, x, y, w, size = 26, highlights = [], stagger = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const hl = (n?: number) => {
    if (n === undefined) return 0;
    let v = 0;
    for (const h of highlights) {
      if (!h.lines.includes(n)) continue;
      v = Math.max(v, progress(frame, h.from, 12) * (h.to === undefined ? 1 : 1 - progress(frame, h.to, 12)));
    }
    return v;
  };
  // continuation rows inherit the number of the row above for highlighting
  let last: number | undefined;
  const nums = rows.map((r) => {
    if (r.n !== undefined) last = r.n;
    else if (r.gap) last = undefined;
    return last;
  });
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        boxSizing: "border-box",
        borderRadius: radius.card,
        background: colors.card,
        border: `2px solid ${colors.rule}`,
        boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
        overflow: "hidden",
        ...appear(frame, fps, at, { distance: 18 }),
      }}
    >
      {title && (
        <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft, padding: "12px 22px", borderBottom: `2px solid ${colors.rule}`, background: colors.paperDeep }}>
          {title}
        </div>
      )}
      <div style={{ padding: "14px 0" }}>
        {rows.map((r, i) => {
          const h = hl(nums[i]);
          return (
            <div
              key={i}
              style={{
                display: "flex",
                fontFamily: fonts.mono,
                fontSize: size,
                lineHeight: 1.5,
                padding: "0 20px 0 14px",
                whiteSpace: "pre",
                background: `rgba(31, 79, 193, ${0.13 * h})`,
                boxShadow: h > 0 ? `inset 5px 0 0 rgba(31,79,193,${h})` : "none",
                opacity: stagger ? progress(frame, at + i * stagger, 10) : 1,
              }}
            >
              <span style={{ width: "2.6ch", flex: "none", textAlign: "right", paddingRight: "1ch", color: h > 0.5 ? colors.pen : colors.inkFaint }}>
                {r.gap ? "" : (r.n ?? "")}
              </span>
              <span style={{ color: r.gap ? colors.inkFaint : colors.ink }}>{r.gap ? "⋮" : r.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
