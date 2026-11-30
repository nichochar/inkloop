/**
 * Small local helpers for chapters 10 to 15 (kept out of src/components so
 * other chapters are not affected). Everything is a function of the frame.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { appear, fadeIn, progress } from "../../../components";
import { colors, fonts, radius, type } from "../../../theme";

/** Opacity that fades in at `at` and (optionally) out at `out`. */
export const vis = (frame: number, at: number, out?: number, dIn = 14, dOut = 12): number =>
  fadeIn(frame, at, dIn) * (out === undefined ? 1 : 1 - progress(frame, out, dOut));

/** Absolutely positioned wrapper that appears (spring) at `at` and can fade out at `out`. */
export const At: React.FC<{
  x: number;
  y: number;
  w?: number;
  h?: number;
  at: number;
  out?: number;
  from?: "up" | "down" | "left" | "right";
  distance?: number;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ x, y, w, h, at, out, from = "up", distance = 14, style, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { from, distance });
  const o = (a.opacity as number) * (out === undefined ? 1 : 1 - progress(frame, out, 12));
  if (o <= 0.001) return null;
  return (
    <div style={{ position: "absolute", left: x, top: y, width: w, height: h, ...style, opacity: o, transform: a.transform }}>
      {children}
    </div>
  );
};

/** Plain bordered box (no animation of its own). */
export const Box: React.FC<{
  tone?: "ink" | "pen" | "red" | "faint";
  dashed?: boolean;
  fill?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ tone = "ink", dashed, fill = colors.card, style, children }) => {
  const c = tone === "pen" ? colors.pen : tone === "red" ? colors.red : tone === "faint" ? colors.rule : colors.ink;
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        borderRadius: radius.node,
        border: `2.5px ${dashed ? "dashed" : "solid"} ${c}`,
        background: fill,
        boxShadow: "0 4px 14px rgba(60,45,20,0.07)",
        ...style,
      }}
    >
      {children}
    </div>
  );
};

/** Inline mono text. */
export const Mono: React.FC<{ size?: number; color?: string; weight?: number; style?: React.CSSProperties; children: React.ReactNode }> = ({
  size = type.small,
  color = colors.ink,
  weight = 400,
  style,
  children,
}) => <span style={{ fontFamily: fonts.mono, fontSize: size, color, fontWeight: weight, ...style }}>{children}</span>;

/** Inline serif text. */
export const Serif: React.FC<{ size?: number; color?: string; weight?: number; italic?: boolean; style?: React.CSSProperties; children: React.ReactNode }> = ({
  size = type.body,
  color = colors.ink,
  weight = 400,
  italic,
  style,
  children,
}) => (
  <span style={{ fontFamily: fonts.serif, fontSize: size, color, fontWeight: weight, fontStyle: italic ? "italic" : undefined, ...style }}>
    {children}
  </span>
);

/** Database cylinder icon. */
export const Cylinder: React.FC<{ w?: number; h?: number; color?: string; fill?: string }> = ({ w = 56, h = 72, color = colors.ink, fill = colors.paperDeep }) => {
  const ry = w * 0.16;
  return (
    <svg width={w + 4} height={h + 4} viewBox={`-2 -2 ${w + 4} ${h + 4}`} style={{ flex: "none", display: "block" }}>
      <path d={`M 0 ${ry} V ${h - ry} A ${w / 2} ${ry} 0 0 0 ${w} ${h - ry} V ${ry}`} fill={fill} stroke={color} strokeWidth={2.5} />
      <ellipse cx={w / 2} cy={ry} rx={w / 2} ry={ry} fill={colors.card} stroke={color} strokeWidth={2.5} />
      <path d={`M 0 ${h * 0.45} A ${w / 2} ${ry} 0 0 0 ${w} ${h * 0.45}`} fill="none" stroke={color} strokeWidth={1.6} opacity={0.5} />
    </svg>
  );
};

/** Key icon (credentials). */
export const KeyIcon: React.FC<{ size?: number; color?: string }> = ({ size = 40, color = colors.ink }) => (
  <svg width={size} height={size} viewBox="0 0 40 40" style={{ flex: "none", display: "block" }}>
    <circle cx={12} cy={20} r={8} fill="none" stroke={color} strokeWidth={3} />
    <path d="M 20 20 H 37 M 31 20 V 27 M 36 20 V 25" fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" />
  </svg>
);

/** Padlock icon. */
export const LockIcon: React.FC<{ size?: number; color?: string; fill?: string }> = ({ size = 30, color = colors.ink, fill = colors.card }) => (
  <svg width={size} height={size} viewBox="0 0 30 30" style={{ flex: "none", display: "block" }}>
    <path d="M 9 13 V 9 A 6 6 0 0 1 21 9 V 13" fill="none" stroke={color} strokeWidth={2.6} />
    <rect x={5} y={13} width={20} height={14} rx={2.5} fill={fill} stroke={color} strokeWidth={2.6} />
    <circle cx={15} cy={20} r={2} fill={color} />
  </svg>
);

/** Clock icon. */
export const ClockIcon: React.FC<{ size?: number; color?: string; handAngle?: number }> = ({ size = 44, color = colors.ink, handAngle = 0 }) => (
  <svg width={size} height={size} viewBox="0 0 44 44" style={{ flex: "none", display: "block" }}>
    <circle cx={22} cy={22} r={19} fill={colors.card} stroke={color} strokeWidth={2.8} />
    <line x1={22} y1={22} x2={22} y2={10} stroke={color} strokeWidth={2.8} strokeLinecap="round" transform={`rotate(${handAngle} 22 22)`} />
    <line x1={22} y1={22} x2={30} y2={22} stroke={color} strokeWidth={2.8} strokeLinecap="round" />
  </svg>
);

/** Small document icon. */
export const DocIcon: React.FC<{ w?: number; color?: string; fill?: string }> = ({ w = 30, color = colors.ink, fill = colors.card }) => (
  <svg width={w} height={w * 1.3} viewBox="0 0 34 44" style={{ flex: "none", display: "block" }}>
    <path d="M 2 2 H 24 L 32 10 V 42 H 2 Z" fill={fill} stroke={color} strokeWidth={2.4} strokeLinejoin="round" />
    <path d="M 24 2 V 10 H 32" fill="none" stroke={color} strokeWidth={2.4} strokeLinejoin="round" />
    {[18, 24, 30].map((yy) => (
      <line key={yy} x1={8} x2={26} y1={yy} y2={yy} stroke={colors.inkFaint} strokeWidth={2} />
    ))}
  </svg>
);

/** Folder icon. */
export const FolderIcon: React.FC<{ w?: number; color?: string }> = ({ w = 44, color = colors.ink }) => (
  <svg width={w} height={w * 0.8} viewBox="0 0 44 35" style={{ flex: "none", display: "block" }}>
    <path d="M 2 6 Q 2 3 5 3 H 16 L 20 8 H 39 Q 42 8 42 11 V 30 Q 42 33 39 33 H 5 Q 2 33 2 30 Z" fill={colors.paperDeep} stroke={color} strokeWidth={2.4} strokeLinejoin="round" />
  </svg>
);

/** Interpolate a point along a polyline by t in 0..1 (by length). */
export const alongPolyline = (pts: [number, number][], t: number): [number, number] => {
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(L);
    total += L;
  }
  let d = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < segs.length; i++) {
    if (d <= segs[i] || i === segs.length - 1) {
      const k = segs[i] === 0 ? 0 : Math.min(1, d / segs[i]);
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k];
    }
    d -= segs[i];
  }
  return pts[pts.length - 1];
};

/** Polyline to an SVG path string. */
export const polyPath = (pts: [number, number][]) => pts.map((p, i) => `${i ? "L" : "M"} ${p[0]} ${p[1]}`).join(" ");
