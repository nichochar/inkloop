/**
 * Chapter 10 · Reading the ink: models second. Two rows: a structure pass
 * (one call per inked page) that groups clusters into annotations, and a
 * transcription pass (per note) read by two models from different vendors,
 * with a tiebreak when they disagree. Then the guard rails and the cost.
 *
 * Facts: packages/core/src/interpret.ts (model ids), packages/interpret/src/
 * transcribe.ts (agree -> high, "models:agree"; tiebreak -> medium,
 * "models:tiebreak", losing readings kept), prompts.ts (literal, null when
 * illegible), packages/core/src/review.ts (quote_verified, unclassified).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Connector, InkPage1, PenBox, PenTick, TabletPage, appear, easeInOut, fadeIn, progress } from "../components";
import { colors, fonts, type } from "../theme";
import { RUNNING } from "../pageGeometry";
import { At, Mono, Serif, vis } from "./parts/ch10to15/common";

export const meta = { id: "S10", chapter: "10", title: "Reading the ink: models second" };

export const C = buildCaptions([
  { text: "The second half uses vision models, but only for what geometry cannot do.", hold: 1 },
  { text: "A structure pass looks at each inked page and groups clusters into annotations: this circle goes with that margin note, and it is about these printed words.", hold: 1.6 },
  { text: "A transcription pass reads each note from a full-resolution crop, with two cheap models from different vendors.", hold: 1.4 },
  { text: "If they agree, confidence is high. If they disagree, a third model breaks the tie and the confidence drops.", hold: 2.6 },
  { text: "Every reading is labelled as a model's guess. The crop of your handwriting is kept as the ground truth.", hold: 4.4 },
]);
export const durationInFrames = C.durationInFrames;

// ---- layout (content box 1728 x 690) ----
const LABEL_W = 340;
const X0 = 380; // content starts here
const ROW2_Y = 340;

// page-px views
const STRUCT_VIEW = { x: 330, y: 1830, w: 1590, h: 673 };
const STRUCT_W = 520;
const STRUCT_H = Math.round((STRUCT_W * STRUCT_VIEW.h) / STRUCT_VIEW.w);
const NOTE_VIEW = { x: 1462, y: 1990, w: 458, h: 330 };
const NOTE_W = 250;
const NOTE_H = Math.round((NOTE_W * NOTE_VIEW.h) / NOTE_VIEW.w);
// clusters, page px (illustration in the analyser's style)
const CL1 = { x: 610, y: 1985, w: 880, h: 165 };
const CL2 = { x: 1484, y: 2030, w: 426, h: 270 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3, c4] = [0, 1, 2, 3, 4].map(C.cue);

  // caption 1 beats
  const row1At = c1 + 4;
  const clustersAt = c1 + 40;
  const inputsAt = c1 + 80;
  const arrow1At = c1 + 120;
  const outAt = c1 + 140;
  const mergeAt = c1 + 170;
  // caption 2
  const row2At = c2 + 4;
  const forkAt = c2 + 50;
  const readAt = c2 + 76;
  // caption 3
  const agreeAt = c3 + 10;
  const disagreeAt = c3 + 120;
  // caption 4
  const shiftAt = c4 + 6;
  const railsAt = c4 + 50;
  const costAt = c4 + 190;

  const framingO = vis(frame, c0 + 6, c1 - 8, 16, 14);
  const row1O = 1 - progress(frame, shiftAt, 18);
  const shift = progress(frame, shiftAt + 6, 30, easeInOut) * ROW2_Y;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="interpret" track={C}>
      {/* ============ caption 0: what is left for models ============ */}
      {framingO > 0 && <Framing at={c0} opacity={framingO} />}

      {/* ============ row 1: structure pass ============ */}
      {row1O > 0 && frame >= row1At && (
        <div style={{ position: "absolute", inset: 0, opacity: row1O }}>
          <LaneLabel y={0} at={row1At} title="Structure pass" sub="once per inked page" models={["claude-sonnet-5-5"]} />

          <div style={{ position: "absolute", left: X0, top: 0, fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, opacity: fadeIn(frame, row1At + 6) }}>
            page image + clusters
          </div>
          <div style={{ position: "absolute", left: X0, top: 40, ...appear(frame, fps, row1At, { distance: 12 }) }}>
            <TabletPage page={1} width={STRUCT_W} height={STRUCT_H} view={STRUCT_VIEW}>
              <InkPage1 at={row1At + 6} parts={["a1"]} />
              <ClusterBox r={CL1} n={1} at={clustersAt} out={mergeAt + 10} />
              <ClusterBox r={CL2} n={2} at={clustersAt + 14} out={mergeAt + 10} />
              <PenBox x={CL1.x - 14} y={CL1.y - 14} w={CL2.x + CL2.w - CL1.x + 28} h={CL2.y + CL2.h - CL1.y + 28} at={mergeAt} duration={26} color={colors.pen} width={10} />
            </TabletPage>
          </div>
          <div style={{ position: "absolute", left: X0, top: 40 + STRUCT_H + 14, display: "flex", gap: 10 }}>
            {["+ block text", "+ cluster list"].map((t, i) => (
              <span key={t} style={{ ...appear(frame, fps, inputsAt + i * 10, { distance: 8 }) }}>
                <Chip2>{t}</Chip2>
              </span>
            ))}
          </div>
          <Connector from={[X0 + STRUCT_W + 20, 140]} to={[X0 + STRUCT_W + 120, 140]} at={arrow1At} duration={14} width={3} color={colors.pen} label={<span style={{ color: colors.pen }}>groups</span>} />

          <At x={X0 + STRUCT_W + 136} y={10} w={1728 - (X0 + STRUCT_W + 136)} at={outAt}>
            <div
              style={{
                boxSizing: "border-box",
                borderRadius: 14,
                border: `2.5px solid ${colors.pen}`,
                background: colors.card,
                padding: "18px 26px",
                boxShadow: `0 0 0 6px ${colors.penSoft}`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span style={{ fontFamily: fonts.mono, fontSize: 30, fontWeight: 700, color: colors.card, background: colors.pen, borderRadius: 8, padding: "2px 12px" }}>a1</span>
                <Mono size={28}>circle · intent: question</Mono>
              </div>
              <OutLine at={outAt + 14}>
                <Mono color={colors.red}>clusters 1 + 2</Mono>
                <Serif size={type.small} color={colors.inkSoft}>
                  one mark and its note
                </Serif>
              </OutLine>
              <OutLine at={outAt + 28}>
                <Mono>block b7 · lines 13–17</Mono>
              </OutLine>
              <OutLine at={outAt + 42}>
                <Serif size={type.label}>“(default 90 s)”</Serif>
                <span style={{ position: "relative", width: 30, height: 30, display: "inline-block" }}>
                  <PenTick x={0} y={2} size={26} at={outAt + 60} width={4} color={colors.pen} />
                </span>
                <Serif size={type.small} color={colors.inkSoft}>
                  found verbatim in b7
                </Serif>
              </OutLine>
            </div>
          </At>
        </div>
      )}

      {/* ============ row 2: transcription pass ============ */}
      {frame >= row2At && (
        <div style={{ position: "absolute", left: 0, top: ROW2_Y - shift, width: 1728, height: 350 }}>
          <LaneLabel y={0} at={row2At} title="Transcription pass" sub="once per note" models={["claude-haiku-5-5", "gemini-3.1-flash-lite"]} />

          <div style={{ position: "absolute", left: X0, top: -6, fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, opacity: fadeIn(frame, row2At + 6) }}>
            full-resolution crop
          </div>
          <div style={{ position: "absolute", left: X0, top: 40, ...appear(frame, fps, row2At, { distance: 12 }) }}>
            <TabletPage page={1} width={NOTE_W} height={NOTE_H} view={NOTE_VIEW}>
              <InkPage1 at={-1000} parts={["a1"]} />
            </TabletPage>
          </div>
          {/* ground truth callout (caption 4) */}
          <div
            style={{
              position: "absolute",
              left: X0 - 8,
              top: 32,
              width: NOTE_W + 16,
              height: NOTE_H + 16,
              border: `3px solid ${colors.ink}`,
              borderRadius: 8,
              opacity: fadeIn(frame, c4 + 40, 14),
            }}
          />
          <div
            style={{
              position: "absolute",
              left: X0,
              top: 40 + NOTE_H + 18,
              fontFamily: fonts.mono,
              fontSize: type.small,
              color: colors.ink,
              opacity: fadeIn(frame, c4 + 46, 14),
              whiteSpace: "nowrap",
            }}
          >
            a1.png
            <br />
            <b>ground truth</b>
          </div>

          {/* fork to two models */}
          <Connector from={[X0 + NOTE_W + 14, 120]} to={[X0 + NOTE_W + 76, 64]} at={forkAt} duration={12} width={3} />
          <Connector from={[X0 + NOTE_W + 14, 160]} to={[X0 + NOTE_W + 76, 236]} at={forkAt + 6} duration={12} width={3} />
          <ModelReading x={X0 + NOTE_W + 86} y={4} model="claude-haiku-5-5" vendor="Anthropic" at={forkAt + 8} readAt={readAt} guessAt={c4 + 70} />
          <ModelReading x={X0 + NOTE_W + 86} y={180} model="gemini-3.1-flash-lite" vendor="Google" at={forkAt + 16} readAt={readAt + 16} guessAt={c4 + 76} />

          {/* outcomes */}
          <Connector from={[1216, 64]} to={[1266, 64]} at={agreeAt} duration={10} width={3} color={colors.pen} />
          <Connector from={[1216, 236]} to={[1266, 236]} at={disagreeAt} duration={10} width={3} color={colors.red} />
          <At x={1276} y={-6} w={452} h={150} at={agreeAt + 8}>
            <Outcome tone="pen" title="same reading" conf="high" source="models:agree">
              <span style={{ fontFamily: fonts.hand, fontWeight: 700, fontSize: 40, color: colors.pen, lineHeight: 1 }}>{RUNNING.a1Note}</span>
            </Outcome>
          </At>
          <At x={1276} y={160} w={452} h={180} at={disagreeAt + 8}>
            <Outcome tone="red" title="readings differ" conf="medium" source="models:tiebreak">
              <span style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.ink, lineHeight: 1.2 }}>
                <span style={{ fontFamily: fonts.mono }}>claude-sonnet-5-5</span> reads the crop. Other readings are kept.
              </span>
            </Outcome>
          </At>
        </div>
      )}

      {/* ============ caption 4: guard rails + cost ============ */}
      {frame >= railsAt - 10 && <GuardRails at={railsAt} costAt={costAt} />}
    </SceneFrame>
  );
};

/** Caption 0: what geometry already decided vs what is left for models. */
const Framing: React.FC<{ at: number; opacity: number }> = ({ at, opacity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const col = (x: number, title: string, sub: string, items: string[], tone: string, start: number) => (
    <div style={{ position: "absolute", left: x, top: 90, width: 700, ...appear(frame, fps, start, { distance: 14 }) }}>
      <div style={{ fontFamily: fonts.serif, fontSize: type.h3, fontWeight: 700, color: tone }}>{title}</div>
      <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, marginTop: 4 }}>{sub}</div>
      <div style={{ marginTop: 26, display: "flex", flexDirection: "column", gap: 16 }}>
        {items.map((t, i) => (
          <div key={t} style={{ fontFamily: fonts.serif, fontSize: type.body, color: colors.ink, opacity: fadeIn(frame, start + 16 + i * 10) }}>
            <span style={{ color: tone, marginRight: 14 }}>—</span>
            {t}
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <div style={{ position: "absolute", inset: 0, opacity }}>
      {col(80, "Geometry decided", "chapter 09 · regions.json", ["where the ink is", "which boxes are ticked", "which printed blocks it touches"], colors.inkSoft, at + 6)}
      {col(940, "Left for models", "vision models", ["which marks belong together", "what a mark is about", "what the handwriting says"], colors.pen, at + 40)}
      <div style={{ position: "absolute", left: 864, top: 100, width: 2, height: 330, background: colors.rule, opacity: fadeIn(frame, at + 30) }} />
    </div>
  );
};

const LaneLabel: React.FC<{ y: number; at: number; title: string; sub: string; models: string[] }> = ({ y, at, title, sub, models }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: 0, top: y, width: LABEL_W, ...appear(frame, fps, at, { distance: 12, from: "left" }) }}>
      <div style={{ fontFamily: fonts.serif, fontSize: 34, fontWeight: 700, lineHeight: 1.1, color: colors.ink, whiteSpace: "nowrap" }}>{title}</div>
      <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, marginTop: 6 }}>{sub}</div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8, marginTop: 14 }}>
        {models.map((m, i) => (
          <span
            key={m}
            style={{
              fontFamily: fonts.mono,
              fontSize: type.small,
              color: colors.pen,
              border: `2px solid ${colors.pen}`,
              background: colors.penSoft,
              borderRadius: 8,
              padding: "3px 10px",
              opacity: fadeIn(frame, at + 12 + i * 8),
              whiteSpace: "nowrap",
            }}
          >
            {m}
          </span>
        ))}
      </div>
    </div>
  );
};

/** Red numbered cluster box, page px. */
const ClusterBox: React.FC<{ r: { x: number; y: number; w: number; h: number }; n: number; at: number; out: number }> = ({ r, n, at, out }) => {
  const frame = useCurrentFrame();
  const o = fadeIn(frame, at, 10) * (1 - progress(frame, out, 14) * 0.75);
  return (
    <>
      <div style={{ position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h, border: `7px solid ${colors.red}`, opacity: o }} />
      <div
        style={{
          position: "absolute",
          left: r.x + 8,
          top: r.y - 92,
          fontFamily: fonts.mono,
          fontWeight: 700,
          fontSize: 80,
          color: colors.red,
          opacity: o,
        }}
      >
        {n}
      </div>
    </>
  );
};

const Chip2: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span
    style={{
      fontFamily: fonts.mono,
      fontSize: type.small,
      color: colors.inkSoft,
      border: `2px solid ${colors.rule}`,
      background: colors.card,
      borderRadius: 8,
      padding: "3px 10px",
      whiteSpace: "nowrap",
    }}
  >
    {children}
  </span>
);

const OutLine: React.FC<{ at: number; children: React.ReactNode }> = ({ at, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 12, ...appear(frame, fps, at, { distance: 8 }) }}>{children}</div>;
};

/** One model's literal reading of the crop. */
const ModelReading: React.FC<{ x: number; y: number; model: string; vendor: string; at: number; readAt: number; guessAt: number }> = ({
  x,
  y,
  model,
  vendor,
  at,
  readAt,
  guessAt,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const w = 1206 - x;
  const p = progress(frame, readAt, 34);
  const edge = -10 + p * 120;
  const mask = `linear-gradient(to right, black ${edge}%, transparent ${edge + 10}%)`;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        height: 120,
        boxSizing: "border-box",
        borderRadius: 12,
        border: `2.5px solid ${colors.ink}`,
        background: colors.card,
        padding: "12px 20px",
        ...appear(frame, fps, at, { distance: 10 }),
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
        <Mono size={type.small} weight={600}>
          {model}
        </Mono>
        <Serif size={22} color={colors.inkFaint} style={{ marginLeft: "auto" }}>
          {vendor}
        </Serif>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 14, marginTop: 6 }}>
        <span style={{ fontFamily: fonts.hand, fontWeight: 700, fontSize: 38, lineHeight: 1.1, color: colors.pen, whiteSpace: "nowrap", WebkitMaskImage: mask, maskImage: mask, opacity: p > 0 ? 1 : 0 }}>
          “{RUNNING.a1Note}”
        </span>
        <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small, color: colors.red, whiteSpace: "nowrap", opacity: fadeIn(frame, guessAt) }}>a guess</span>
      </div>
    </div>
  );
};

const Outcome: React.FC<{ tone: "pen" | "red"; title: string; conf: string; source: string; children: React.ReactNode }> = ({ tone, title, conf, source, children }) => {
  const c = tone === "pen" ? colors.pen : colors.red;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        borderRadius: 12,
        border: `2.5px ${tone === "red" ? "dashed" : "solid"} ${c}`,
        background: colors.card,
        padding: "10px 18px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
        <Serif size={type.small} weight={700} color={c}>
          {title}
        </Serif>
        <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.card, background: c, borderRadius: 6, padding: "0 8px" }}>{conf}</span>
      </div>
      <div style={{ flex: 1, display: "flex", alignItems: "center" }}>{children}</div>
      <Mono size={22} color={colors.inkSoft}>
        source: {source}
      </Mono>
    </div>
  );
};

/** Caption 4: guard rails and cost. */
const GuardRails: React.FC<{ at: number; costAt: number }> = ({ at, costAt }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rails: React.ReactNode[] = [
    "Transcribe literally; never correct the writer",
    "Illegible is null, never a guess",
    <>
      Quote not found verbatim in the block: <span style={{ fontFamily: fonts.mono, fontSize: type.small }}>quote_verified: false</span>
    </>,
    "Every value records its source and a confidence",
    "The crop is kept as the ground truth",
    <>
      Ink no model can place: <span style={{ fontFamily: fonts.mono, fontSize: type.small }}>unclassified</span>, never dropped
    </>,
  ];
  return (
    <div style={{ position: "absolute", left: 0, top: 380, width: 1728 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: 48, rowGap: 16 }}>
        {rails.map((r, i) => {
          const a = at + i * 18;
          return (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 16, ...appear(frame, fps, a, { distance: 10, from: "left" }) }}>
              <span style={{ position: "relative", width: 32, height: 32, flex: "none", border: `2.5px solid ${colors.ink}`, borderRadius: 4, boxSizing: "border-box" }}>
                <PenTick x={0} y={0} size={28} at={a + 8} width={4} color={colors.pen} />
              </span>
              <span style={{ fontFamily: fonts.serif, fontSize: 30, color: colors.ink, lineHeight: 1.2 }}>{r}</span>
            </div>
          );
        })}
      </div>
      <div
        style={{
          marginTop: 30,
          paddingTop: 18,
          borderTop: `2px solid ${colors.rule}`,
          fontFamily: fonts.serif,
          fontSize: type.small,
          color: colors.inkSoft,
          lineHeight: 1.35,
          opacity: fadeIn(frame, costAt, 16),
        }}
      >
        Cost: about <b style={{ color: colors.ink }}>$0.17</b> per 1,000 crops on Haiku 5.5, <b style={{ color: colors.ink }}>$0.61</b> on Gemini 3.1 Flash-Lite: well under a dollar a
        month at personal volume. With one API key it runs single-model and says so in the review.
      </div>
    </div>
  );
};
