/**
 * Pen primitives: strokes that draw on like a pen.
 *
 * Coordinates are px in the PARENT element's coordinate system. Each primitive
 * renders its own overflow-visible <svg> at the parent's origin, so the same
 * component works on the frame, inside a content box, or inside a
 * <TabletPage> overlay (where the units are page px, 1920x2560).
 *
 * All timing props are frames relative to the enclosing Sequence/scene.
 */
import React from "react";
import { getLength } from "@remotion/paths";
import { useCurrentFrame } from "remotion";
import { colors, fonts } from "../theme";
import { ease, easeInOut, progress } from "./motion";

type Pt = [number, number];

/** Smooth path through points (Catmull-Rom converted to cubic Beziers). */
export const smoothPath = (pts: Pt[]): string => {
  if (pts.length < 2) return "";
  let d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${c1[0].toFixed(2)} ${c1[1].toFixed(2)}, ${c2[0].toFixed(2)} ${c2[1].toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return d;
};

const svgStyle: React.CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  overflow: "visible",
  pointerEvents: "none",
};

export type StrokeProps = {
  /** Frame at which drawing starts. */
  at: number;
  /** Frames to draw the whole stroke (default 20). */
  duration?: number;
  color?: string;
  /** Stroke width in parent px (default 4.5). On a TabletPage use ~10. */
  width?: number;
  opacity?: number;
};

/**
 * Draw an SVG path on like a pen stroke (animated stroke-dashoffset).
 *
 *   <DrawPath d="M 0 0 C 50 0, 50 100, 100 100" at={10} duration={20} />
 */
export const DrawPath: React.FC<
  StrokeProps & { d: string; dashed?: boolean; fill?: string; linecap?: "round" | "butt" }
> = ({ d, at, duration = 20, color = colors.pen, width = 4.5, opacity = 1, dashed, fill, linecap = "round" }) => {
  const frame = useCurrentFrame();
  const len = React.useMemo(() => Math.max(1, getLength(d)), [d]);
  const p = progress(frame, at, duration, easeInOut);
  if (p <= 0) return null;
  // Dashed lines: reveal with a mask-like trick by clipping the dash pattern
  // via a second solid path is overkill; instead fade dashed lines in.
  const style: React.SVGProps<SVGPathElement> = dashed
    ? { strokeDasharray: `${width * 2.6} ${width * 2.2}`, opacity: opacity * p }
    : { strokeDasharray: `${len} ${len}`, strokeDashoffset: len * (1 - p), opacity };
  return (
    <svg width={1} height={1} style={svgStyle}>
      <path
        d={d}
        fill={fill ?? "none"}
        stroke={color}
        strokeWidth={width}
        strokeLinecap={linecap}
        strokeLinejoin="round"
        {...style}
      />
    </svg>
  );
};

/** Deterministic tiny pseudo-random from a seed. */
const rand = (seed: number) => {
  const x = Math.sin(seed * 999.13) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Hand-drawn ellipse around a rect (slight overshoot, like a real circle).
 *
 *   <PenCircle x={820} y={2010} w={300} h={70} at={40} />
 */
export const PenCircle: React.FC<
  StrokeProps & { x: number; y: number; w: number; h: number; seed?: number; pad?: number }
> = ({ x, y, w, h, seed = 1, pad = 0, duration = 24, ...rest }) => {
  const d = React.useMemo(() => {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = w / 2 + pad;
    const ry = h / 2 + pad;
    const pts: Pt[] = [];
    const start = -2.5 + rand(seed) * 0.3;
    const sweep = Math.PI * 2 + 0.5;
    const n = 40;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const a = start + sweep * t;
      const wob = 1 + 0.035 * Math.sin(a * 2 + seed) + 0.07 * t;
      pts.push([cx + Math.cos(a) * rx * wob, cy + Math.sin(a) * ry * wob - t * ry * 0.12]);
    }
    return smoothPath(pts);
  }, [x, y, w, h, seed, pad]);
  return <DrawPath d={d} duration={duration} {...rest} />;
};

/**
 * Hand-drawn underline from (x1, y) to (x2, y), with a slight natural sag.
 *
 *   <PenUnderline x1={1290} x2={1385} y={1352} at={60} />
 */
export const PenUnderline: React.FC<StrokeProps & { x1: number; x2: number; y: number }> = ({
  x1,
  x2,
  y,
  duration = 14,
  ...rest
}) => {
  const span = x2 - x1;
  const d = smoothPath([
    [x1, y + 1],
    [x1 + span * 0.35, y + span * 0.012 + 2],
    [x1 + span * 0.7, y + span * 0.008 + 1],
    [x2, y - span * 0.01 - 1],
  ]);
  return <DrawPath d={d} duration={duration} {...rest} />;
};

/**
 * Tick (check mark) inside a box at x, y with size `size`.
 *
 *   <PenTick x={150} y={1556} size={54} at={30} />
 */
export const PenTick: React.FC<StrokeProps & { x: number; y: number; size: number }> = ({
  x,
  y,
  size: s,
  duration = 12,
  ...rest
}) => {
  const d = smoothPath([
    [x + s * 0.12, y + s * 0.52],
    [x + s * 0.3, y + s * 0.7],
    [x + s * 0.42, y + s * 0.86],
    [x + s * 0.7, y + s * 0.35],
    [x + s * 1.02, y - s * 0.12],
  ]);
  return <DrawPath d={d} duration={duration} {...rest} />;
};

/**
 * Hand-drawn arrow from `from` to `to`. `bend` curves it (fraction of length,
 * positive bends to the left of the direction of travel). The head is drawn
 * after the shaft.
 *
 *   <PenArrow from={[1150, 2040]} to={[1500, 1900]} bend={0.2} at={70} />
 */
export const PenArrow: React.FC<
  StrokeProps & { from: Pt; to: Pt; bend?: number; head?: number }
> = ({ from, to, bend = 0.15, head, at, duration = 20, ...rest }) => {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const L = Math.hypot(dx, dy);
  const nx = -dy / L;
  const ny = dx / L;
  const cx = (x1 + x2) / 2 + nx * L * bend;
  const cy = (y1 + y2) / 2 + ny * L * bend;
  const shaft = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
  // tangent at the end
  const tx = x2 - cx;
  const ty = y2 - cy;
  const tl = Math.hypot(tx, ty);
  const ux = tx / tl;
  const uy = ty / tl;
  const hs = head ?? Math.max(14, (rest.width ?? 4.5) * 4.2);
  const ang = 0.5;
  const rot = (a: number): Pt => [
    x2 - hs * (ux * Math.cos(a) - uy * Math.sin(a)),
    y2 - hs * (uy * Math.cos(a) + ux * Math.sin(a)),
  ];
  const [hx1, hy1] = rot(ang);
  const [hx2, hy2] = rot(-ang);
  const headD = `M ${hx1} ${hy1} L ${x2} ${y2} L ${hx2} ${hy2}`;
  const shaftDur = Math.round(duration * 0.75);
  return (
    <>
      <DrawPath d={shaft} at={at} duration={shaftDur} {...rest} />
      <DrawPath d={headD} at={at + shaftDur} duration={duration - shaftDur + 2} {...rest} />
    </>
  );
};

/**
 * Handwritten note in Caveat that "writes on" left to right, line by line.
 * Position is the top-left of the text box in parent px. Use "\n" for lines.
 *
 *   <HandNote x={1500} y={1850} size={64} at={80} text={"too long?\ntry 30s"} />
 */
export const HandNote: React.FC<{
  x: number;
  y: number;
  text: string;
  at: number;
  /** Frames to write the whole note (default: ~2.2 frames per character). */
  duration?: number;
  size?: number;
  color?: string;
  rotate?: number;
  weight?: 500 | 700;
  lineHeight?: number;
  align?: "left" | "center";
}> = ({ x, y, text, at, duration, size = 44, color = colors.pen, rotate = -2, weight = 700, lineHeight = 1.05, align = "left" }) => {
  const frame = useCurrentFrame();
  const lines = text.split("\n");
  const total = lines.reduce((n, l) => n + Math.max(1, l.length), 0);
  const dur = duration ?? Math.round(total * 2.2);
  let acc = 0;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        transform: `rotate(${rotate}deg)`,
        transformOrigin: "left top",
        fontFamily: fonts.hand,
        fontWeight: weight,
        fontSize: size,
        lineHeight,
        color,
        whiteSpace: "pre",
        textAlign: align,
        pointerEvents: "none",
      }}
    >
      {lines.map((line, i) => {
        const start = at + (acc / total) * dur;
        const len = (Math.max(1, line.length) / total) * dur;
        acc += Math.max(1, line.length);
        const p = progress(frame, start, len, (t) => ease(t));
        const edge = -10 + p * 120;
        const mask = `linear-gradient(to right, black ${edge}%, transparent ${edge + 10}%)`;
        return (
          <div key={i} style={{ WebkitMaskImage: mask, maskImage: mask, opacity: p > 0 ? 1 : 0, padding: `0 ${size * 0.35}px`, margin: `0 ${-size * 0.35}px` }}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
};

/**
 * Hand-drawn rectangle (slightly irregular), drawn on as one stroke.
 */
export const PenBox: React.FC<StrokeProps & { x: number; y: number; w: number; h: number; seed?: number }> = ({
  x,
  y,
  w,
  h,
  seed = 2,
  duration = 26,
  ...rest
}) => {
  const j = (k: number) => (rand(seed + k) - 0.5) * Math.min(w, h) * 0.04;
  const d = `M ${x + j(1)} ${y + j(2)} L ${x + w + j(3)} ${y + j(4)} L ${x + w + j(5)} ${y + h + j(6)} L ${x + j(7)} ${y + h + j(8)} Z`;
  return <DrawPath d={d} duration={duration} {...rest} />;
};
