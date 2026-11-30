/**
 * Chapter 06 · Decisions: PDF, and no Python. Two decision cards
 * (question -> options -> choice -> why). Card A shows why a fixed layout
 * matters with a live reflow demo; card B the typesetter choice; then the
 * honest status: bundle size, local speed, unmeasured cold start.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, HandNote, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius } from "../theme";
import { Mark } from "./parts/ch04to09/helpers";

export const meta = { id: "S06", chapter: "06", title: "Decisions: PDF, and no Python" };

export const C = buildCaptions([
  { text: "Two decisions shaped this stage. First: PDF, because a fixed layout means ink at a pixel always sits on the same printed word.", hold: 1.5 },
  { text: "Second: you asked for no Python and no Docker. So the typesetter is Typst compiled to WebAssembly, running inside an ordinary Worker.", hold: 1.5 },
  { text: "It fits the bundle limit and is fast locally. Its cold start on Cloudflare's network has not been measured yet.", hold: 1 },
]);
export const durationInFrames = C.durationInFrames;

const COL_W = 846;
const A_X = 0;
const B_X = 1728 - COL_W;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);
  const dimA = 1 - 0.4 * progress(frame, c1, 16);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="typeset" track={C}>
      {/* ---------------- Card A ---------------- */}
      <div style={{ position: "absolute", left: A_X, top: 0, width: COL_W, opacity: dimA }}>
        <DecisionCard title="Why PDF on the tablet?" at={c0 + 4} active={frame < c1}>
          <Option at={c0 + 30} mark="tick" name="PDF" chosen>
            fixed layout: a stroke at a pixel always sits on the same word. Ink lives in a sidecar file, so the original is never modified.
          </Option>
          <Option at={c0 + 56} mark="cross" name="EPUB">
            reflows, so mapping ink back to words is fragile
          </Option>
          <Option at={c0 + 76} mark="cross" name=".note">
            the content becomes a background image
          </Option>
          <ReflowDemo at={c0 + 110} />
        </DecisionCard>
      </div>

      {/* ---------------- Card B ---------------- */}
      <div style={{ position: "absolute", left: B_X, top: 0, width: COL_W }}>
        <DecisionCard title="Typesetting with no Python or Docker?" at={c1 + 2} active={frame >= c1}>
          <div style={{ position: "relative", height: 100, marginBottom: 4 }}>
            <HandNote x={0} y={0} text={"“I don't like python and docker”"} size={50} at={c1 + 20} duration={40} color={colors.pen} rotate={-1.5} />
            <div style={{ position: "absolute", right: 0, top: 62, fontFamily: fonts.serif, fontStyle: "italic", fontSize: 26, color: colors.inkSoft, opacity: fadeIn(frame, c1 + 60, 12) }}>
              you said; the prototype was Python
            </div>
          </div>
          <Option at={c1 + 80} mark="cross" name="Python in a Cloudflare Container" />
          <Option at={c1 + 104} mark="tick" name="Typst compiled to WebAssembly" chosen>
            inside a plain Worker
          </Option>
          <EngineChips at={c1 + 140} />
        </DecisionCard>
        <StatusPanel at={c2 + 4} />
      </div>
    </SceneFrame>
  );
};

const DecisionCard: React.FC<{ title: string; at: number; active: boolean; children: React.ReactNode }> = ({ title, at, active, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div
      style={{
        boxSizing: "border-box",
        width: COL_W,
        padding: "22px 32px 24px",
        borderRadius: radius.card,
        background: colors.card,
        border: `2.5px solid ${active ? colors.pen : colors.rule}`,
        boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
        ...appear(frame, fps, at, { distance: 18 }),
      }}
    >
      <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, lineHeight: 1.15, color: colors.ink, marginBottom: 16 }}>{title}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>{children}</div>
    </div>
  );
};

const Option: React.FC<{ at: number; mark: "tick" | "cross"; name: string; chosen?: boolean; children?: React.ReactNode }> = ({ at, mark, name, chosen, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ display: "flex", gap: 18, alignItems: "flex-start", ...appear(frame, fps, at, { distance: 12, from: "left" }) }}>
      <div style={{ marginTop: 4 }}>
        <Mark kind={mark} size={34} p={progress(frame, at + 10, 10)} />
      </div>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 34, lineHeight: 1.2, color: chosen ? colors.pen : colors.inkSoft }}>{name}</span>
          {chosen && (
            <span style={{ opacity: fadeIn(frame, at + 16, 10) }}>
              <Chip tone="pen" solid size={24}>
                chosen
              </Chip>
            </span>
          )}
        </div>
        {children && <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.3, color: chosen ? colors.ink : colors.inkSoft, marginTop: 4 }}>{children}</div>}
      </div>
    </div>
  );
};

/**
 * Mono text so the circle's pixel position is exact: in the fixed layout it
 * sits on "(default 90 s)"; after a reflow the same pixels hold other words.
 */
const ReflowDemo: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const size = 24;
  const cw = size * 0.6;
  const lh = size * 1.4;
  const fixed = ["A path is ready once it", "has been quiet for", "(default 90 s)."];
  const reflowed = ["A path is ready once", "it has been quiet", "for (default 90 s)."];
  // circle around "(default 90 s)" = line 3, cols 0..14 of the fixed layout
  const circ = { x: -6, y: 2 * lh - 2, w: 14 * cw + 12, h: lh + 4 };
  const reflowAt = at + 70;
  const r = progress(frame, reflowAt, 14);
  const panel = (lines: string[], key: string, opacity: number) => (
    <div key={key} style={{ position: "absolute", left: 18, top: 12, opacity, fontFamily: fonts.mono, fontSize: size, lineHeight: `${lh}px`, whiteSpace: "pre", color: colors.ink }}>
      {lines.join("\n")}
    </div>
  );
  const box = (label: React.ReactNode, children: React.ReactNode, a: number, extra?: React.ReactNode) => (
    <div style={{ ...appear(frame, fps, a, { distance: 10 }) }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft, marginBottom: 6 }}>{label}</div>
      <div style={{ position: "relative", width: 372, height: 3 * lh + 26, background: "#fff", border: `2px solid ${colors.rule}`, borderRadius: 8 }}>
        {children}
        {extra}
      </div>
    </div>
  );
  const ring = (color: string) => (
    <svg width={circ.w} height={circ.h} style={{ position: "absolute", left: 18 + circ.x, top: 12 + circ.y, overflow: "visible" }}>
      <ellipse cx={circ.w / 2} cy={circ.h / 2} rx={circ.w / 2} ry={circ.h / 2} fill="none" stroke={color} strokeWidth={3.5} />
    </svg>
  );
  return (
    <div style={{ display: "flex", gap: 30, marginTop: 2 }}>
      {box("PDF: fixed", <>{panel(fixed, "f", 1)}</>, at, <span style={{ opacity: fadeIn(frame, at + 20, 10) }}>{ring(colors.pen)}</span>)}
      {box(
        <>
          <span>EPUB: reflows</span>
          <span style={{ fontFamily: fonts.hand, fontWeight: 700, fontSize: 36, lineHeight: 1, color: colors.red, opacity: fadeIn(frame, reflowAt + 14, 10) }}>wrong words</span>
        </>,
        <>
          {panel(fixed, "a", 1 - r)}
          {panel(reflowed, "b", r)}
        </>,
        at + 24,
        <>
          <span style={{ opacity: fadeIn(frame, at + 44, 10) }}>{ring(r > 0.5 ? colors.red : colors.pen)}</span>
        </>,
      )}
    </div>
  );
};

const EngineChips: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const jobs = ["typesets", "places foreign PDF pages", "rasterises PNGs", "reports element positions"];
  return (
    <div style={{ marginTop: 2 }}>
      <div style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.inkSoft, marginBottom: 10, opacity: fadeIn(frame, at, 12) }}>one engine that:</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {jobs.map((j, i) => (
          <span key={j} style={appear(frame, fps, at + 10 + i * 12, { distance: 10 })}>
            <Chip tone="pen" size={27}>
              {j}
            </Chip>
          </span>
        ))}
      </div>
    </div>
  );
};

/** Caption 3: bundle gauge, local speed, unmeasured cold start. */
const StatusPanel: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fill = progress(frame, at + 14, 34);
  const BAR = 360;
  const used = (39 / 64) * BAR;
  const row = (a: number, kind: "tick" | "open", children: React.ReactNode) => (
    <div style={{ display: "flex", alignItems: "center", gap: 16, ...appear(frame, fps, a, { distance: 10, from: "left" }) }}>
      {kind === "tick" ? <Mark kind="tick" size={32} p={progress(frame, a + 8, 10)} /> : <Mark kind="open" size={32} />}
      <div style={{ fontFamily: fonts.serif, fontSize: 30, lineHeight: 1.25, color: colors.ink }}>{children}</div>
    </div>
  );
  return (
    <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 12, opacity: fadeIn(frame, at, 10) }}>
      {row(
        at,
        "tick",
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <span>bundle</span>
          <div style={{ position: "relative", width: BAR, height: 26, borderRadius: 6, border: `2px solid ${colors.ink}`, background: colors.card }}>
            <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: used * fill, background: colors.pen, borderRadius: 4 }} />
          </div>
          <span style={{ fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft, whiteSpace: "nowrap" }}>
            <span style={{ color: colors.pen, fontWeight: 700, opacity: fadeIn(frame, at + 40, 10) }}>≈ 39</span> of 64 MiB
          </span>
        </div>,
      )}
      {row(at + 56, "tick", <>fast locally: the 3-page test document in about 0.2 s</>)}
      {row(
        at + 96,
        "open",
        <>
          cold start on Cloudflare's network: <span style={{ color: colors.red, fontWeight: 600 }}>not measured yet</span>
        </>,
      )}
    </div>
  );
};
