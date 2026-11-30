/**
 * Small local helpers for chapters 16 to 21 (kept out of the shared
 * components so concurrent chapter work does not collide).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { appear, fadeIn, PenTick } from "../../../components";
import { colors, fonts, type } from "../../../theme";

/** A horizontal swimlane band with its label cell on the left. */
export const LaneBand: React.FC<{
  y: number;
  h: number;
  width: number;
  labelW: number;
  label: string;
  sub?: string;
  at: number;
}> = ({ y, h, width, labelW, label, sub, at }) => {
  const frame = useCurrentFrame();
  const o = fadeIn(frame, at, 16);
  return (
    <div style={{ position: "absolute", left: 0, top: y, width, height: h, opacity: o }}>
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: 14,
          background: "rgba(233, 227, 214, 0.55)",
          border: `1.5px solid ${colors.rule}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: labelW,
          height: h,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          paddingLeft: 24,
          boxSizing: "border-box",
          borderRight: `1.5px solid ${colors.rule}`,
        }}
      >
        <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 34, lineHeight: 1.1, color: colors.ink }}>{label}</div>
        {sub && <div style={{ fontFamily: fonts.mono, fontSize: type.small, lineHeight: 1.3, color: colors.inkFaint, marginTop: 6 }}>{sub}</div>}
      </div>
    </div>
  );
};

/** Empty (or ticked) little checkbox drawn inline. */
export const Box: React.FC<{ size?: number; tickAt?: number; color?: string }> = ({ size = 26, tickAt, color = colors.pen }) => (
  <span style={{ position: "relative", display: "inline-block", width: size, height: size, flex: "none", verticalAlign: "middle" }}>
    <span style={{ position: "absolute", inset: 0, border: `2.5px solid ${colors.ink}`, borderRadius: 3 }} />
    {tickAt !== undefined && <PenTick x={0} y={0} size={size} at={tickAt} width={size * 0.14} color={color} />}
  </span>
);

/** A line that springs in at `at` (for staggered card contents). */
export const Line: React.FC<{ at: number; style?: React.CSSProperties; children: React.ReactNode; from?: "up" | "left" }> = ({
  at,
  style,
  children,
  from = "up",
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return <div style={{ ...appear(frame, fps, at, { distance: 10, from }), ...style }}>{children}</div>;
};

/** Small document glyph. */
export const DocGlyph: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <svg width={size} height={size * 1.3} viewBox="0 0 34 44" style={{ flex: "none" }}>
    <path d="M 2 2 H 24 L 32 10 V 42 H 2 Z" fill={colors.card} stroke={colors.ink} strokeWidth={2.4} strokeLinejoin="round" />
    <path d="M 24 2 V 10 H 32" fill="none" stroke={colors.ink} strokeWidth={2.4} strokeLinejoin="round" />
    {[18, 24, 30].map((yy) => (
      <line key={yy} x1={8} x2={26} y1={yy} y2={yy} stroke={colors.inkFaint} strokeWidth={2} />
    ))}
  </svg>
);
