/**
 * The "inkloop" wordmark with its pen-drawn "oo" loop (same construction as
 * chapter 00's title, at any size). Local copy so chapter 00 stays untouched.
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { fadeIn, progress, smoothPath } from "../../../components";
import { colors, fonts } from "../../../theme";

const loopFor = (size: number) => {
  const xh = size * 0.5;
  const ax = size * 0.56;
  const ay = xh * 1.52;
  const cx = ax + 8;
  const cy = -xh / 2;
  const pts: [number, number][] = [];
  const n = 90;
  const t0 = Math.PI;
  const sweep = Math.PI * 2 + 0.22;
  for (let i = 0; i <= n; i++) {
    const t = t0 - sweep * (i / n);
    const den = 1 + Math.sin(t) ** 2;
    const drift = 1 + 0.03 * (i / n);
    pts.push([cx + (ax * Math.cos(t) * drift) / den, cy + (ay * Math.sin(t) * Math.cos(t) * drift) / den]);
  }
  return { d: smoothPath(pts), width: cx * 2 };
};

export const Wordmark: React.FC<{ size: number; at: number; loopDuration?: number }> = ({ size, at, loopDuration = 40 }) => {
  const frame = useCurrentFrame();
  const loop = React.useMemo(() => loopFor(size), [size]);
  const p = progress(frame, at + 6, loopDuration, (t) => t * t * (3 - 2 * t));
  const len = 2000;
  return (
    <div style={{ display: "flex", alignItems: "baseline", fontFamily: fonts.serif, fontWeight: 600, fontSize: size, lineHeight: 1, color: colors.ink, letterSpacing: "-0.01em" }}>
      <span style={{ opacity: fadeIn(frame, at, 16) }}>inkl</span>
      <svg width={loop.width} height={size * 0.6} viewBox={`0 ${-size * 0.6} ${loop.width} ${size * 0.6}`} style={{ overflow: "visible", margin: `0 ${size * 0.03}px 0 ${size * 0.076}px` }}>
        <path
          d={loop.d}
          fill="none"
          stroke={colors.pen}
          strokeWidth={size * 0.085}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={len}
          strokeDasharray={`${len} ${len}`}
          strokeDashoffset={len * (1 - p)}
        />
      </svg>
      <span style={{ opacity: fadeIn(frame, at + loopDuration - 4, 12) }}>p</span>
    </div>
  );
};
