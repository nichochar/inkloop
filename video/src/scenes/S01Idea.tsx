/**
 * Chapter 01 · The idea. Agent card emits documents -> Manta with page 1 and
 * the running pen example -> structured review card -> loop back to the agent.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import {
  SceneFrame,
  buildCaptions,
  Card,
  Chip,
  Connector,
  DrawPath,
  DoneTick,
  InkPage1,
  TabletPage,
  appear,
  fadeIn,
  tabletOuterSize,
} from "../components";
import { colors, fonts, type } from "../theme";
import { lines } from "../narration";

export const meta = { id: "S01", chapter: "01", title: "The idea" };

export const C = buildCaptions(lines("S01"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// Layout (content-box px, 1728 x 720)
const TAB_W = 420;
const TAB = tabletOuterSize(TAB_W);
const TAB_X = (1728 - TAB.width) / 2;
const TAB_Y = 84;
const COL_W = 470;
const LEFT_X = 0;
const RIGHT_X = 1728 - COL_W;
const AGENT = { x: LEFT_X, y: 110, w: COL_W, h: 360 };
const YOU = { x: LEFT_X, y: 500, w: COL_W, h: 200 };
const REVIEW = { x: RIGHT_X, y: 110, w: COL_W, h: 470 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const c0 = C.cue(0);
  const c1 = C.cue(1);
  const c2 = C.cue(2);
  // Line 3 is two halves: Done -> review -> agent (first ~4.5 s), then "Articles and PDFs…" (the read profile).
  const readAt = c2 + 134;
  const inkAt = c1 + 54; // "…so you review with a pen"
  const doneAt = c2 + 6; // "Tick Done"

  const docs = ["plan.md", "PR explanation", "questionnaire"];

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ---------- Agent card ---------- */}
      <Card x={AGENT.x} y={AGENT.y} w={AGENT.w} h={AGENT.h} title="An agent" meta="writes" at={c0}>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {docs.map((d, i) => (
            <div key={d} style={{ display: "flex", alignItems: "center", gap: 18, ...appear(frame, fps, c0 + [52, 74, 102][i], { from: "left", distance: 18 }) }}>
              <DocIcon />
              <span style={{ fontFamily: fonts.serif, fontSize: type.body, color: colors.ink }}>{d}</span>
            </div>
          ))}
        </div>
      </Card>

      {/* ---------- You card (second half of line 3: the read profile) ---------- */}
      <Card x={YOU.x} y={YOU.y} w={YOU.w} h={YOU.h} title="Or you" meta="want to read" at={readAt} style={{ borderStyle: "dashed" }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {["article", "email", "PDF"].map((d, i) => (
            <span key={d} style={{ ...appear(frame, fps, readAt + 14 + i * 8, { distance: 10 }) }}>
              <Chip size={type.small}>{d}</Chip>
            </span>
          ))}
        </div>
      </Card>

      {/* ---------- Tablet ---------- */}
      <div style={{ position: "absolute", left: TAB_X, top: TAB_Y, ...appear(frame, fps, c1 + 8, { distance: 24 }) }}>
        <TabletPage page={1} width={TAB_W} device>
          <InkPage1 at={inkAt} parts={["a1"]} />
          {/* a2's underline goes on while the a1 note is being written, so all ink is down before Done */}
          <InkPage1 at={c1 + 18} parts={["a2"]} />
          <DoneTick at={doneAt} />
        </TabletPage>
      </div>
      <div
        style={{
          position: "absolute",
          left: TAB_X,
          width: TAB.width,
          top: TAB_Y + TAB.height + 14,
          textAlign: "center",
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.inkSoft,
          opacity: fadeIn(frame, c1 + 36, 12),
        }}
      >
        Supernote Manta
      </div>

      {/* ---------- Zoom inset on the ink (until the review arrives) ---------- */}
      <ZoomInset at={inkAt - 4} out={doneAt + 8} />

      {/* agent -> tablet */}
      <Connector from={[AGENT.x + AGENT.w + 14, AGENT.y + 150]} to={[TAB_X - 16, AGENT.y + 150]} at={c1} duration={16} label="inkloop" color={colors.ink} />
      {/* you -> tablet (dashed) */}
      <Connector from={[YOU.x + YOU.w + 14, YOU.y + 90]} to={[TAB_X - 16, YOU.y + 30]} at={readAt + 24} duration={16} dashed color={colors.inkSoft} />

      {/* tablet -> review */}
      <Connector from={[TAB_X + TAB.width + 16, AGENT.y + 150]} to={[REVIEW.x - 14, AGENT.y + 150]} at={doneAt + 22} duration={16} label="Done" color={colors.pen} />

      {/* ---------- Review card ---------- */}
      <Card x={REVIEW.x} y={REVIEW.y} w={REVIEW.w} h={REVIEW.h} title="Structured review" at={doneAt + 42} tone="pen">
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <ReviewRow at={doneAt + 56} id="a1" kind="circle · question" where="L13–17" quote="(default 90 s)" note="too long? try 30s" />
          <ReviewRow at={doneAt + 68} id="a2" kind="underline · emphasize" where="L7" quote="three duplicate reviews" />
          <div style={{ display: "flex", alignItems: "center", gap: 12, ...appear(frame, fps, doneAt + 80, { distance: 10 }) }}>
            <Chip tone="pen">cb3</Chip>
            <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.ink }}>checkbox ticked</span>
          </div>
        </div>
      </Card>

      {/* ---------- loop back to the agent ---------- */}
      <LoopBack at={doneAt + 92} />
    </SceneFrame>
  );
};

/** Page region shown magnified next to the tablet while the pen writes. */
const ZOOM_VIEW = { x: 600, y: 1950, w: 1320, h: 340 };
const ZOOM_W = 500;
const ZOOM_H = Math.round((ZOOM_W * ZOOM_VIEW.h) / ZOOM_VIEW.w);
const ZOOM_POS = { x: RIGHT_X - 30, y: 360 };

const ZoomInset: React.FC<{ at: number; out: number }> = ({ at, out }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const o = fadeIn(frame, at, 14) * (1 - fadeIn(frame, out, 12));
  if (o <= 0) return null;
  // source rect on the tablet screen, in content-box px
  const bezel = Math.round(TAB_W * 0.05);
  const s = TAB_W / 1920;
  const sx = TAB_X + bezel + ZOOM_VIEW.x * s;
  const sy = TAB_Y + bezel + ZOOM_VIEW.y * s;
  const sw = ZOOM_VIEW.w * s;
  const sh = ZOOM_VIEW.h * s;
  return (
    <div style={{ position: "absolute", inset: 0, opacity: o }}>
      {/* outline on the tablet */}
      <div style={{ position: "absolute", left: sx, top: sy, width: sw, height: sh, border: `2px solid ${colors.penMid}`, borderRadius: 4 }} />
      {/* guide lines */}
      <svg width={1} height={1} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
        <line x1={sx + sw} y1={sy} x2={ZOOM_POS.x} y2={ZOOM_POS.y} stroke={colors.penMid} strokeWidth={2} />
        <line x1={sx + sw} y1={sy + sh} x2={ZOOM_POS.x} y2={ZOOM_POS.y + ZOOM_H} stroke={colors.penMid} strokeWidth={2} />
      </svg>
      <div
        style={{
          position: "absolute",
          left: ZOOM_POS.x,
          top: ZOOM_POS.y,
          WebkitMaskImage: "linear-gradient(to right, transparent 0%, black 9%)",
          maskImage: "linear-gradient(to right, transparent 0%, black 9%)",
          ...appear(frame, fps, at, { distance: 12 }),
        }}
      >
        <TabletPage page={1} width={ZOOM_W} height={ZOOM_H} view={ZOOM_VIEW} sheet={false} style={{ borderRadius: 6 }}>
          <InkPage1 at={at + 4} parts={["a1"]} />
        </TabletPage>
      </div>
    </div>
  );
};

const ReviewRow: React.FC<{ at: number; id: string; kind: string; where: string; quote: string; note?: string }> = ({ at, id, kind, where, quote, note }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, ...appear(frame, fps, at, { distance: 10 }) }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Chip tone="pen">{id}</Chip>
        <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.ink }}>{kind}</span>
      </div>
      <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft }}>
        {where} <span style={{ fontFamily: fonts.serif, color: colors.ink }}>“{quote}”</span>
      </div>
      {note && <div style={{ fontFamily: fonts.hand, fontWeight: 700, fontSize: 36, lineHeight: 1, color: colors.pen }}>“{note}”</div>}
    </div>
  );
};

/** Arc from the review card over the tablet back to the agent card. */
const LoopBack: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const x1 = REVIEW.x + REVIEW.w / 2;
  const x2 = AGENT.x + AGENT.w / 2;
  const y = REVIEW.y - 14;
  const top = 6;
  const d = `M ${x1} ${y} C ${x1} ${top}, ${x1 - 160} ${top}, ${(x1 + x2) / 2} ${top} S ${x2} ${top}, ${x2} ${y}`;
  return (
    <>
      <DrawPath d={d} at={at} duration={40} color={colors.pen} width={4} />
      <DrawPath d={`M ${x2 - 12} ${y - 18} L ${x2} ${y} L ${x2 + 12} ${y - 18}`} at={at + 38} duration={6} color={colors.pen} width={4} />
      <div
        style={{
          position: "absolute",
          left: (x1 + x2) / 2,
          top: top - 2,
          transform: "translate(-50%, -50%)",
          background: colors.paper,
          padding: "0 18px",
          fontFamily: fonts.hand,
          fontWeight: 700,
          fontSize: 44,
          lineHeight: 1,
          color: colors.pen,
          opacity: fadeIn(frame, at + 20, 14),
        }}
      >
        the agent acts on it
      </div>
    </>
  );
};

const DocIcon: React.FC = () => (
  <svg width={30} height={38} viewBox="0 0 34 44" style={{ flex: "none" }}>
    <path d="M 2 2 H 24 L 32 10 V 42 H 2 Z" fill={colors.card} stroke={colors.ink} strokeWidth={2.4} strokeLinejoin="round" />
    <path d="M 24 2 V 10 H 32" fill="none" stroke={colors.ink} strokeWidth={2.4} strokeLinejoin="round" />
    {[18, 24, 30].map((yy) => (
      <line key={yy} x1={8} x2={26} y1={yy} y2={yy} stroke={colors.inkFaint} strokeWidth={2} />
    ))}
  </svg>
);
