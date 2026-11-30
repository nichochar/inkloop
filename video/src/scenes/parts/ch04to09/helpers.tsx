/**
 * Local helpers for chapters 04 to 09 (kept out of src/components so they do
 * not collide with other agents' work).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { appear, fadeIn, progress } from "../../../components";
import { colors, fonts, radius, type } from "../../../theme";

/** Visibility window: fades in at `from`, out at `to` (if given). */
export const windowOpacity = (frame: number, from: number, to?: number, fin = 14, fout = 12) =>
  fadeIn(frame, from, fin) * (to === undefined ? 1 : 1 - progress(frame, to, fout));

/** Absolutely positioned box that fades in/out over a window. */
export const Phase: React.FC<{
  from: number;
  to?: number;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ from, to, style, children }) => {
  const frame = useCurrentFrame();
  const o = windowOpacity(frame, from, to);
  if (o <= 0) return null;
  return <div style={{ position: "absolute", inset: 0, opacity: o, ...style }}>{children}</div>;
};

/** Absolutely positioned text block. */
export const Text: React.FC<{
  x: number;
  y: number;
  w?: number;
  size?: number;
  font?: "serif" | "mono" | "hand";
  weight?: number;
  color?: string;
  italic?: boolean;
  align?: "left" | "center" | "right";
  at?: number;
  out?: number;
  lineHeight?: number;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ x, y, w, size = type.body, font = "serif", weight = 400, color = colors.ink, italic, align = "left", at, out, lineHeight = 1.25, style, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = at === undefined ? {} : appear(frame, fps, at, { distance: 12 });
  const o = (at === undefined ? 1 : (a.opacity as number)) * (out === undefined ? 1 : 1 - progress(frame, out, 12));
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        fontFamily: fonts[font],
        fontSize: size,
        fontWeight: weight,
        fontStyle: italic ? "italic" : "normal",
        lineHeight,
        color,
        textAlign: align,
        ...a,
        opacity: o,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

/** Inline mono span. */
export const M: React.FC<{ children: React.ReactNode; color?: string }> = ({ children, color }) => (
  <span style={{ fontFamily: fonts.mono, fontSize: "0.86em", color }}>{children}</span>
);

/** Small document icon. */
export const DocIcon: React.FC<{ size?: number; color?: string; fill?: string }> = ({ size = 34, color = colors.ink, fill = colors.card }) => (
  <svg width={size * 0.78} height={size} viewBox="0 0 34 44" style={{ flex: "none" }}>
    <path d="M 2 2 H 24 L 32 10 V 42 H 2 Z" fill={fill} stroke={color} strokeWidth={2.6} strokeLinejoin="round" />
    <path d="M 24 2 V 10 H 32" fill="none" stroke={color} strokeWidth={2.6} strokeLinejoin="round" />
    {[18, 24, 30].map((yy) => (
      <line key={yy} x1={8} x2={26} y1={yy} y2={yy} stroke={colors.inkFaint} strokeWidth={2} />
    ))}
  </svg>
);

/** Padlock icon. */
export const LockIcon: React.FC<{ size?: number; color?: string }> = ({ size = 26, color = colors.ink }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ flex: "none" }}>
    <rect x={4} y={10.5} width={16} height={11} rx={2} fill="none" stroke={color} strokeWidth={2.2} />
    <path d="M 8 10.5 V 7.5 A 4 4 0 0 1 16 7.5 V 10.5" fill="none" stroke={color} strokeWidth={2.2} />
  </svg>
);

/** Small ✓ / ✗ / open-box mark (vector, not a glyph). */
export const Mark: React.FC<{ kind: "tick" | "cross" | "open"; size?: number; p?: number }> = ({ kind, size = 32, p = 1 }) => {
  const s = size;
  if (kind === "open")
    return (
      <svg width={s} height={s} style={{ flex: "none" }}>
        <rect x={2} y={2} width={s - 4} height={s - 4} rx={4} fill="none" stroke={colors.ink} strokeWidth={2.5} />
      </svg>
    );
  const color = kind === "tick" ? colors.pen : colors.red;
  const d =
    kind === "tick"
      ? `M ${s * 0.16} ${s * 0.55} L ${s * 0.4} ${s * 0.8} L ${s * 0.86} ${s * 0.18}`
      : `M ${s * 0.2} ${s * 0.2} L ${s * 0.8} ${s * 0.8} M ${s * 0.8} ${s * 0.2} L ${s * 0.2} ${s * 0.8}`;
  const len = kind === "tick" ? s * 1.05 : s * 1.75;
  return (
    <svg width={s} height={s} style={{ flex: "none", overflow: "visible" }}>
      <path d={d} fill="none" stroke={color} strokeWidth={s * 0.13} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`${len} ${len}`} strokeDashoffset={len * (1 - p)} />
    </svg>
  );
};

/** Three-state field badge: empty / marked / ambiguous with the active one filled. */
export const StateBadge: React.FC<{ state: "empty" | "marked" | "ambiguous"; at: number; size?: number }> = ({ state, at, size = type.small }) => {
  const frame = useCurrentFrame();
  const p = progress(frame, at, 12);
  return (
    <div style={{ display: "flex", gap: 8 }}>
      {(["empty", "marked", "ambiguous"] as const).map((s) => {
        const on = s === state;
        const c = s === "marked" ? colors.pen : s === "ambiguous" ? colors.red : colors.inkSoft;
        return (
          <span
            key={s}
            style={{
              fontFamily: fonts.mono,
              fontSize: size,
              lineHeight: 1,
              padding: `${size * 0.28}px ${size * 0.42}px`,
              borderRadius: radius.chip,
              border: `2px solid ${on ? c : colors.rule}`,
              background: on ? `color-mix(in srgb, ${c} ${Math.round(100 * p)}%, ${colors.card})` : colors.card,
              color: on && p > 0.5 ? colors.card : on ? c : colors.inkFaint,
              fontWeight: on ? 700 : 400,
            }}
          >
            {s}
          </span>
        );
      })}
    </div>
  );
};

/** Rounded pill "button" as on a device toolbar. */
export const DeviceButton: React.FC<{ label: string; size?: number; pressed?: number }> = ({ label, size = 28, pressed = 0 }) => (
  <span
    style={{
      display: "inline-block",
      fontFamily: fonts.serif,
      fontWeight: 700,
      fontSize: size,
      lineHeight: 1,
      padding: `${size * 0.35}px ${size * 0.7}px`,
      borderRadius: 999,
      border: `2.5px solid ${colors.ink}`,
      background: pressed > 0 ? `rgba(29,28,26,${0.85 * pressed})` : colors.card,
      color: pressed > 0.5 ? colors.card : colors.ink,
      transform: `scale(${1 - 0.06 * Math.sin(Math.PI * Math.min(1, pressed))})`,
    }}
  >
    {label}
  </span>
);

/** Map page px to the display coords of a page shown at (x, y) with width w (full page view). */
export const pageMap = (x: number, y: number, w: number) => {
  const s = w / 1920;
  return {
    s,
    px: (px: number) => x + px * s,
    py: (py: number) => y + py * s,
    rect: (r: { x: number; y: number; w: number; h: number }) => ({ x: x + r.x * s, y: y + r.y * s, w: r.w * s, h: r.h * s }),
  };
};
