/**
 * Diagram primitives. All positioned ones take x/y (and w/h) in the parent's
 * px (usually the SceneFrame content box) and an `at` frame to appear.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { colors, fonts, radius, type } from "../theme";
import { appear, fadeIn, progress } from "./motion";
import { DrawPath, PenTick } from "./Pen";

export type Tone = "ink" | "pen" | "red" | "faint";

const toneColor = (t: Tone) =>
  t === "pen" ? colors.pen : t === "red" ? colors.red : t === "faint" ? colors.inkFaint : colors.ink;

/**
 * Small inline label: mono text in a thin rounded outline.
 *
 *   <Chip tone="pen">Idempotency-Key</Chip>
 */
export const Chip: React.FC<{
  children: React.ReactNode;
  tone?: Tone;
  /** Filled background in the tone colour (text becomes paper). */
  solid?: boolean;
  size?: number;
  mono?: boolean;
  style?: React.CSSProperties;
}> = ({ children, tone = "ink", solid, size = type.small, mono = true, style }) => {
  const c = toneColor(tone);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        fontFamily: mono ? fonts.mono : fonts.serif,
        fontSize: size,
        lineHeight: 1,
        padding: `${size * 0.3}px ${size * 0.45}px`,
        borderRadius: radius.chip,
        border: `2px solid ${solid ? c : tone === "ink" ? colors.rule : c}`,
        background: solid ? c : tone === "pen" ? colors.penSoft : tone === "red" ? colors.redSoft : colors.card,
        color: solid ? colors.card : c,
        whiteSpace: "nowrap",
        ...style,
      }}
    >
      {children}
    </span>
  );
};

/** Alias of Chip. */
export const Tag = Chip;

/**
 * Labelled box for diagrams. Appears at `at`. `active` outlines it in pen
 * blue; `dim` greys it out.
 *
 *   <Node x={0} y={200} w={300} h={140} label="inkloop-hub" subtitle="Worker" tags={["D1", "R2"]} at={20} />
 */
export const Node: React.FC<{
  x: number;
  y: number;
  w: number;
  h?: number;
  label: React.ReactNode;
  subtitle?: React.ReactNode;
  tags?: React.ReactNode[];
  at?: number;
  active?: boolean;
  dim?: boolean;
  mono?: boolean;
  /** Label font size (default 38). */
  size?: number;
  align?: "center" | "left";
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ x, y, w, h, label, subtitle, tags, at = 0, active, dim, mono, size = 38, align = "center", style, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 16 });
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        height: h,
        boxSizing: "border-box",
        padding: "20px 24px",
        borderRadius: radius.node,
        background: colors.card,
        border: `2.5px solid ${active ? colors.pen : dim ? colors.rule : colors.ink}`,
        boxShadow: active
          ? `0 0 0 6px ${colors.penSoft}, 0 6px 18px rgba(60,45,20,0.08)`
          : "0 4px 14px rgba(60,45,20,0.07)",
        display: "flex",
        flexDirection: "column",
        alignItems: align === "center" ? "center" : "flex-start",
        justifyContent: "center",
        textAlign: align,
        gap: 10,
        opacity: (a.opacity as number) * (dim ? 0.55 : 1),
        transform: a.transform,
        ...style,
      }}
    >
      <div
        style={{
          fontFamily: mono ? fonts.mono : fonts.serif,
          fontWeight: 600,
          fontSize: size,
          lineHeight: 1.1,
          color: active ? colors.pen : colors.ink,
        }}
      >
        {label}
      </div>
      {subtitle && (
        <div style={{ fontFamily: fonts.serif, fontSize: type.small + 2, lineHeight: 1.25, color: colors.inkSoft }}>
          {subtitle}
        </div>
      )}
      {tags && tags.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: align === "center" ? "center" : "flex-start" }}>
          {tags.map((t, i) => (
            <Chip key={i}>{t}</Chip>
          ))}
        </div>
      )}
      {children}
    </div>
  );
};

/**
 * Clean (not hand-drawn) connector between two points that draws on, with an
 * optional arrow head and a label at its midpoint. `bend` curves it
 * (fraction of length). Use PenArrow for hand-drawn arrows.
 *
 *   <Connector from={[300, 270]} to={[500, 270]} at={30} label="RPC" />
 */
export const Connector: React.FC<{
  from: [number, number];
  to: [number, number];
  at: number;
  duration?: number;
  bend?: number;
  color?: string;
  width?: number;
  arrow?: boolean;
  dashed?: boolean;
  label?: React.ReactNode;
  /** Label offset from the midpoint in px. */
  labelOffset?: [number, number];
}> = ({ from, to, at, duration = 18, bend = 0, color = colors.ink, width = 3, arrow = true, dashed, label, labelOffset = [0, -30] }) => {
  const frame = useCurrentFrame();
  const [x1, y1] = from;
  const [x2, y2] = to;
  const L = Math.hypot(x2 - x1, y2 - y1) || 1;
  const nx = -(y2 - y1) / L;
  const ny = (x2 - x1) / L;
  const cx = (x1 + x2) / 2 + nx * L * bend;
  const cy = (y1 + y2) / 2 + ny * L * bend;
  const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
  const tx = x2 - cx;
  const ty = y2 - cy;
  const tl = Math.hypot(tx, ty) || 1;
  const ux = tx / tl;
  const uy = ty / tl;
  const hs = 8 + width * 3;
  const head = `M ${x2 - ux * hs - uy * hs * 0.55} ${y2 - uy * hs + ux * hs * 0.55} L ${x2} ${y2} L ${x2 - ux * hs + uy * hs * 0.55} ${y2 - uy * hs - ux * hs * 0.55}`;
  const midX = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
  const midY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
  return (
    <>
      <DrawPath d={d} at={at} duration={duration} color={color} width={width} dashed={dashed} linecap="butt" />
      {arrow && <DrawPath d={head} at={at + duration - 4} duration={6} color={color} width={width} />}
      {label !== undefined && (
        <div
          style={{
            position: "absolute",
            left: midX + labelOffset[0],
            top: midY + labelOffset[1],
            transform: "translate(-50%, -50%)",
            fontFamily: fonts.mono,
            fontSize: type.small,
            color: colors.inkSoft,
            whiteSpace: "nowrap",
            opacity: fadeIn(frame, at + duration * 0.6, 12),
          }}
        >
          {label}
        </div>
      )}
    </>
  );
};

/** Alias of Connector. */
export const Arrow = Connector;

/**
 * Panel with an optional title row. Absolutely positioned when x/y are given,
 * otherwise a normal block. Appears at `at`.
 *
 *   <Card x={0} y={0} w={600} title="review" at={10}>…</Card>
 */
export const Card: React.FC<{
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  title?: React.ReactNode;
  /** Small mono text right of the title (e.g. a file name). */
  meta?: React.ReactNode;
  at?: number;
  tone?: Tone;
  padding?: number;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ x, y, w, h, title, meta, at = 0, tone = "ink", padding = 32, style, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 18 });
  const positioned = x !== undefined && y !== undefined;
  return (
    <div
      style={{
        position: positioned ? "absolute" : "relative",
        left: x,
        top: y,
        width: w,
        height: h,
        boxSizing: "border-box",
        padding,
        borderRadius: radius.card,
        background: colors.card,
        border: `2px solid ${tone === "ink" ? colors.rule : toneColor(tone)}`,
        boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
        ...a,
        ...style,
      }}
    >
      {(title || meta) && (
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16, marginBottom: 18 }}>
          {title && (
            <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.h3, lineHeight: 1.1, color: tone === "ink" ? colors.ink : toneColor(tone) }}>
              {title}
            </div>
          )}
          {meta && <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>{meta}</div>}
        </div>
      )}
      {children}
    </div>
  );
};

/**
 * Pen-blue outline around a rect, drawn on, with a label. Works in any
 * coordinate system (frame px or page px; scale `width`/`size` for pages).
 *
 *   <Callout x={1462} y={0} w={458} h={2560} label="note margin" at={40} width={8} size={70} />
 */
export const Callout: React.FC<{
  x: number;
  y: number;
  w: number;
  h: number;
  label?: React.ReactNode;
  at: number;
  duration?: number;
  /** Where the label sits relative to the rect. */
  labelPos?: "top" | "bottom" | "left" | "right";
  color?: string;
  width?: number;
  /** Label font size. */
  size?: number;
  pad?: number;
  r?: number;
}> = ({ x, y, w, h, label, at, duration = 22, labelPos = "top", color = colors.pen, width = 3.5, size = type.label, pad = 8, r = 10 }) => {
  const frame = useCurrentFrame();
  const X = x - pad;
  const Y = y - pad;
  const W = w + pad * 2;
  const H = h + pad * 2;
  const d = `M ${X + r} ${Y} H ${X + W - r} Q ${X + W} ${Y} ${X + W} ${Y + r} V ${Y + H - r} Q ${X + W} ${Y + H} ${X + W - r} ${Y + H} H ${X + r} Q ${X} ${Y + H} ${X} ${Y + H - r} V ${Y + r} Q ${X} ${Y} ${X + r} ${Y} Z`;
  const gap = size * 0.4;
  const labelStyle: React.CSSProperties =
    labelPos === "top"
      ? { left: X, top: Y - gap, transform: "translateY(-100%)" }
      : labelPos === "bottom"
        ? { left: X, top: Y + H + gap }
        : labelPos === "left"
          ? { left: X - gap, top: Y + H / 2, transform: "translate(-100%, -50%)", textAlign: "right" }
          : { left: X + W + gap, top: Y + H / 2, transform: "translateY(-50%)" };
  return (
    <>
      <DrawPath d={d} at={at} duration={duration} color={color} width={width} />
      {label !== undefined && (
        <div
          style={{
            position: "absolute",
            ...labelStyle,
            fontFamily: fonts.mono,
            fontWeight: 500,
            fontSize: size,
            lineHeight: 1.15,
            color,
            whiteSpace: "nowrap",
            opacity: fadeIn(frame, at + duration * 0.5, 12),
          }}
        >
          {label}
        </div>
      )}
    </>
  );
};

export type LedgerRow = {
  text: React.ReactNode;
  /** Frame the row appears. */
  at: number;
  /** "tick" draws a tick at `tickAt` (default at + 12); "open" stays empty; "cross" draws an x. */
  state?: "tick" | "open" | "cross";
  tickAt?: number;
  /** Secondary line under the text. */
  detail?: React.ReactNode;
};

/**
 * Checklist rows that appear one by one and tick on.
 *
 *   <Ledger rows={[{ text: "479 tests pass", at: 20, state: "tick" }]} />
 */
export const Ledger: React.FC<{
  rows: LedgerRow[];
  size?: number;
  gap?: number;
  color?: string;
  style?: React.CSSProperties;
}> = ({ rows, size = type.body, gap = 22, color = colors.pen, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const box = Math.round(size * 1.0);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap, ...style }}>
      {rows.map((r, i) => {
        const a = appear(frame, fps, r.at, { distance: 14, from: "left" });
        const tAt = r.tickAt ?? r.at + 12;
        return (
          <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: size * 0.55, ...a }}>
            <div style={{ position: "relative", width: box, height: box, flex: "none", marginTop: size * 0.18 }}>
              <div style={{ position: "absolute", inset: 0, border: `2.5px solid ${colors.ink}`, borderRadius: 4 }} />
              {r.state === "tick" && <PenTick x={0} y={0} size={box} at={tAt} color={color} width={size * 0.13} />}
              {r.state === "cross" && (
                <>
                  <DrawPath d={`M ${box * 0.2} ${box * 0.2} L ${box * 0.8} ${box * 0.8}`} at={tAt} duration={7} color={colors.red} width={size * 0.11} />
                  <DrawPath d={`M ${box * 0.8} ${box * 0.2} L ${box * 0.2} ${box * 0.8}`} at={tAt + 6} duration={7} color={colors.red} width={size * 0.11} />
                </>
              )}
            </div>
            <div>
              <div style={{ fontFamily: fonts.serif, fontSize: size, lineHeight: 1.3, color: colors.ink }}>{r.text}</div>
              {r.detail && (
                <div style={{ fontFamily: fonts.serif, fontSize: size * 0.78, lineHeight: 1.3, color: colors.inkSoft, marginTop: 4 }}>{r.detail}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

/** A thin progress-driven highlight bar (marker style) behind inline text. */
export const Highlight: React.FC<{ at: number; duration?: number; color?: string; children: React.ReactNode }> = ({
  at,
  duration = 14,
  color = "rgba(31, 79, 193, 0.16)",
  children,
}) => {
  const frame = useCurrentFrame();
  const p = progress(frame, at, duration);
  return (
    <span
      style={{
        backgroundImage: `linear-gradient(${color}, ${color})`,
        backgroundRepeat: "no-repeat",
        backgroundSize: `${p * 100}% 100%`,
        padding: "0 4px",
        margin: "0 -4px",
        borderRadius: 4,
      }}
    >
      {children}
    </span>
  );
};
