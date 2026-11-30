/**
 * The central diagram of the video (chapter 03, reused small in chapter 21):
 * the 7-stage chain, the Item status track under it, a page token that
 * travels along, and the "hours or days" gap between tablet and Done.
 *
 * Coordinates: the diagram is `width` px wide (default 1728 = content box)
 * and ~520 px tall; it positions itself at (x, y) in its parent.
 *
 *   <PipelineDiagram x={0} y={100}
 *     stageAt={[10, 40, 70, 100, 130, 160, 190]}
 *     statusAt={10} token={[[20, 0], [60, 1], [90, 2]]} gapAt={120} />
 */
import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { colors, fonts, type } from "../theme";
import { SIDE_STATUSES, STAGES } from "../pipeline";
import { appear, fadeIn, progress } from "./motion";
import { DrawPath, PenTick } from "./Pen";

const SUBTITLES: Record<string, string> = {
  source: "a document arrives",
  typeset: "3:4 PDF + layout",
  tablet: "device transport",
  ink: "you write",
  done: "explicit signal",
  interpret: "geometry + models",
  sinks: "push the review",
};

export const PipelineDiagram: React.FC<{
  x?: number;
  y?: number;
  width?: number;
  /** Frame each of the 7 stages appears (connector to it draws just before). Omit = all at 0. */
  stageAt?: number[];
  /** Frame the status track appears; omit to hide it. */
  statusAt?: number;
  /** Token keyframes: [frame, stageIndex]. Token position is interpolated; statuses light as it passes. */
  token?: [number, number][];
  /** Frame the "hours or days" gap appears; omit to hide. */
  gapAt?: number;
  /** Frame the failed / cancelled side statuses appear; omit to hide. */
  sidesAt?: number;
  /** Frame a loop arrow from sinks back to source draws on (chapter 21). */
  loopAt?: number;
  /** Highlight one stage (pen-blue), e.g. for a "you are here" moment. */
  highlight?: number;
  /** Frame from which all stages get highlighted together (closing beat). */
  allActiveAt?: number;
  /** Hide stage subtitles (compact version). */
  compact?: boolean;
}> = ({ x = 0, y = 0, width = 1728, stageAt, statusAt, token, gapAt, sidesAt, loopAt, highlight, allActiveAt, compact }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const n = STAGES.length;
  const gap = compact ? 44 : 56;
  const nodeW = (width - gap * (n - 1)) / n;
  const nodeH = compact ? 96 : 132;
  const top = 96; // room for the gap bracket above
  const cx = (i: number) => i * (nodeW + gap) + nodeW / 2;
  const at = (i: number) => stageAt?.[i] ?? 0;

  // token position in stage units
  const tokenPos =
    token && token.length > 0
      ? interpolate(
          frame,
          token.map((k) => k[0]),
          token.map((k) => k[1]),
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : null;
  const tokenVisible = token && token.length > 0 ? fadeIn(frame, token[0][0] - 8, 10) : 0;

  const laneY = top + nodeH + 52; // token lane
  const statusY = laneY + 70; // status pill centre
  const allActive = allActiveAt !== undefined ? progress(frame, allActiveAt, 15) : 0;

  return (
    <div style={{ position: "absolute", left: x, top: y, width, height: statusY + 140 }}>
      {/* gap bracket: tablet .. Done */}
      {gapAt !== undefined && <GapBracket x1={cx(2)} x2={cx(4)} y={top - 22} at={gapAt} />}

      {/* connectors */}
      {STAGES.map((s, i) => {
        if (i === 0) return null;
        const x1 = cx(i - 1) + nodeW / 2 + 6;
        const x2 = cx(i) - nodeW / 2 - 8;
        const yy = top + nodeH / 2;
        const start = at(i) - 10;
        return (
          <React.Fragment key={s.id}>
            <DrawPath d={`M ${x1} ${yy} L ${x2} ${yy}`} at={start} duration={10} color={colors.ink} width={3} linecap="butt" />
            <DrawPath d={`M ${x2 - 12} ${yy - 8} L ${x2} ${yy} L ${x2 - 12} ${yy + 8}`} at={start + 8} duration={5} color={colors.ink} width={3} />
          </React.Fragment>
        );
      })}

      {/* stage nodes */}
      {STAGES.map((s, i) => {
        const a = appear(frame, fps, at(i), { distance: 14 });
        const isHl = highlight === i;
        const isDone = s.id === "done";
        const act = Math.max(isHl ? 1 : 0, allActive);
        const border = act > 0.5 ? colors.pen : colors.ink;
        return (
          <div
            key={s.id}
            style={{
              position: "absolute",
              left: cx(i) - nodeW / 2,
              top,
              width: nodeW,
              height: nodeH,
              boxSizing: "border-box",
              borderRadius: 12,
              border: `2.5px solid ${border}`,
              background: colors.card,
              boxShadow: act > 0 ? `0 0 0 ${6 * act}px ${colors.penSoft}` : "0 4px 14px rgba(60,45,20,0.07)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              ...a,
            }}
          >
            <div
              style={{
                fontFamily: fonts.serif,
                fontWeight: 700,
                fontSize: compact ? 32 : 36,
                lineHeight: 1,
                color: act > 0.5 ? colors.pen : isDone ? colors.ink : colors.ink,
              }}
            >
              {isDone ? <DoneLabel size={compact ? 32 : 36} tickAt={token ? litFrame(token, i) : undefined} /> : s.label}
            </div>
            {!compact && (
              <div style={{ fontFamily: fonts.serif, fontSize: type.small, lineHeight: 1.15, color: colors.inkSoft, textAlign: "center", padding: "0 8px" }}>
                {SUBTITLES[s.id]}
              </div>
            )}
          </div>
        );
      })}

      {/* status track */}
      {statusAt !== undefined && (
        <>
          {/* the track grows with the token (or spans all statuses without one) */}
          <div
            style={{
              position: "absolute",
              left: cx(0),
              top: statusY - 1.5,
              height: 3,
              width: Math.max(0, cx(Math.min(5, tokenPos ?? 5)) - cx(0)),
              background: colors.penMid,
              opacity: fadeIn(frame, statusAt, 12),
            }}
          />
          <div
            style={{
              position: "absolute",
              left: 0,
              top: statusY - 74,
              fontFamily: fonts.mono,
              fontSize: type.small,
              color: colors.inkFaint,
              opacity: fadeIn(frame, statusAt, 12),
            }}
          >
            Item status
          </div>
          {STAGES.map((s, i) => {
            if (!s.status) {
              return (
                <div
                  key={s.id}
                  style={{
                    position: "absolute",
                    left: cx(i),
                    top: statusY,
                    transform: "translate(-50%, -50%)",
                    fontFamily: fonts.mono,
                    fontSize: type.small,
                    color: colors.inkFaint,
                    opacity: fadeIn(frame, at(i) + 10, 12) * fadeIn(frame, statusAt, 12),
                  }}
                >
                  deliveries
                </div>
              );
            }
            const lit = tokenPos === null ? 1 : progress(frame, litFrame(token!, i), 10);
            const visible = fadeIn(frame, Math.max(statusAt, at(i)), 12);
            return (
              <div
                key={s.id}
                style={{
                  position: "absolute",
                  left: cx(i),
                  top: statusY,
                  transform: "translate(-50%, -50%)",
                  fontFamily: fonts.mono,
                  fontSize: type.small,
                  fontWeight: lit > 0.5 ? 700 : 400,
                  lineHeight: 1,
                  padding: "10px 16px",
                  borderRadius: 999,
                  border: `2px solid ${lit > 0.5 ? colors.pen : colors.rule}`,
                  background: lit > 0.5 ? colors.pen : colors.paper,
                  color: lit > 0.5 ? colors.card : colors.inkFaint,
                  opacity: visible,
                }}
              >
                {s.status}
              </div>
            );
          })}
        </>
      )}

      {/* side statuses */}
      {sidesAt !== undefined && (
        <div
          style={{
            position: "absolute",
            left: cx(0) - 40,
            top: statusY + 58,
            display: "flex",
            alignItems: "center",
            gap: 14,
            fontFamily: fonts.mono,
            fontSize: type.small,
            color: colors.inkFaint,
            opacity: fadeIn(frame, sidesAt, 14),
          }}
        >
          <span style={{ fontFamily: fonts.serif }}>plus, from any step:</span>
          {SIDE_STATUSES.map((st) => (
            <span key={st} style={{ padding: "6px 14px", borderRadius: 999, border: `2px solid ${colors.rule}` }}>
              {st}
            </span>
          ))}
        </div>
      )}

      {/* token */}
      {tokenPos !== null && tokenVisible > 0 && (
        <div
          style={{
            position: "absolute",
            left: cx(0) + tokenPos * (nodeW + gap) - 17,
            top: laneY - 24,
            opacity: tokenVisible,
          }}
        >
          <PageToken />
        </div>
      )}

      {/* loop back */}
      {loopAt !== undefined && (
        <>
          <DrawPath
            d={`M ${cx(6)} ${top + nodeH + 8} C ${cx(6)} ${top + nodeH + 150}, ${cx(0)} ${top + nodeH + 150}, ${cx(0)} ${top + nodeH + 14}`}
            at={loopAt}
            duration={40}
            color={colors.pen}
            width={4}
          />
          <DrawPath
            d={`M ${cx(0) - 11} ${top + nodeH + 30} L ${cx(0)} ${top + nodeH + 14} L ${cx(0) + 11} ${top + nodeH + 30}`}
            at={loopAt + 38}
            duration={6}
            color={colors.pen}
            width={4}
          />
        </>
      )}
    </div>
  );
};

/** Frame at which the token reaches stage i (first keyframe with index >= i). */
const litFrame = (keys: [number, number][], i: number): number => {
  for (let k = 0; k < keys.length; k++) {
    const [f, s] = keys[k];
    if (s >= i - 0.001) {
      if (k === 0) return f;
      const [pf, ps] = keys[k - 1];
      if (s === ps) return f;
      return pf + ((i - ps) / (s - ps)) * (f - pf);
    }
  }
  return Number.POSITIVE_INFINITY;
};

/** "Done" with a little box, echoing the page footer; ticked at `tickAt`. */
const DoneLabel: React.FC<{ size: number; tickAt?: number }> = ({ size, tickAt }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: size * 0.3 }}>
    Done
    <span style={{ position: "relative", width: size * 0.8, height: size * 0.8, border: `3px solid ${colors.ink}`, boxSizing: "border-box", display: "inline-block" }}>
      {tickAt !== undefined && Number.isFinite(tickAt) && <PenTick x={0} y={0} size={size * 0.8 - 6} at={tickAt} width={4} color={colors.pen} />}
    </span>
  </span>
);

/** Small page icon (the travelling Item). */
export const PageToken: React.FC<{ size?: number }> = ({ size = 34 }) => {
  const h = size * 1.3;
  return (
    <svg width={size} height={h} viewBox="0 0 34 44" style={{ overflow: "visible", filter: "drop-shadow(0 3px 4px rgba(60,45,20,0.25))" }}>
      <path d="M 2 2 H 24 L 32 10 V 42 H 2 Z" fill={colors.card} stroke={colors.ink} strokeWidth={2.2} strokeLinejoin="round" />
      <path d="M 24 2 V 10 H 32" fill="none" stroke={colors.ink} strokeWidth={2.2} strokeLinejoin="round" />
      {[17, 23, 29, 35].map((yy, i) => (
        <line key={yy} x1={7} x2={i === 3 ? 18 : 27} y1={yy} y2={yy} stroke={colors.inkFaint} strokeWidth={2} />
      ))}
    </svg>
  );
};

const GapBracket: React.FC<{ x1: number; x2: number; y: number; at: number }> = ({ x1, x2, y, at }) => {
  const frame = useCurrentFrame();
  const d = `M ${x1} ${y + 14} Q ${x1} ${y} ${x1 + 16} ${y} L ${x2 - 16} ${y} Q ${x2} ${y} ${x2} ${y + 14}`;
  return (
    <>
      <DrawPath d={d} at={at} duration={24} color={colors.red} width={3} dashed />
      <div
        style={{
          position: "absolute",
          left: (x1 + x2) / 2,
          top: y - 12,
          transform: "translate(-50%, -100%)",
          display: "flex",
          alignItems: "center",
          gap: 12,
          fontFamily: fonts.hand,
          fontWeight: 700,
          fontSize: 44,
          lineHeight: 1,
          color: colors.red,
          background: colors.paper,
          padding: "0 14px",
          opacity: fadeIn(frame, at + 8, 14),
        }}
      >
        <Clock at={at} />
        hours or days
      </div>
    </>
  );
};

const Clock: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const t = Math.max(0, frame - at);
  const minute = (t * 3) % 360;
  const hour = (t * 0.25) % 360;
  return (
    <svg width={38} height={38} viewBox="-19 -19 38 38">
      <circle r={16} fill="none" stroke={colors.red} strokeWidth={2.5} />
      <line x1={0} y1={0} x2={0} y2={-11} stroke={colors.red} strokeWidth={2.5} strokeLinecap="round" transform={`rotate(${minute})`} />
      <line x1={0} y1={0} x2={0} y2={-7} stroke={colors.red} strokeWidth={2.5} strokeLinecap="round" transform={`rotate(${hour})`} />
    </svg>
  );
};
