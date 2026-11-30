/**
 * Chapter 18 · How it was built. A vertical timeline of the afternoon of
 * 29 Nov 2026 (19:13 to 22:06) with agents appearing as dots in waves, and a
 * side panel that changes with the narration: the research topics, your
 * answers, what the reviews found.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, DrawPath, appear, fadeIn, fadeOut, progress } from "../components";
import { colors, fonts, radius, type } from "../theme";
import { Box } from "./parts/ch16to21/ui";

export const meta = { id: "S18", chapter: "18", title: "How it was built" };

export const C = buildCaptions([
  { text: "All of this was built by agents in about three hours.", hold: 2.6 },
  { text: "Research first, then your decisions, then a spec and shared types, so builders could work in parallel.", hold: 4.2 },
  { text: "Two independent reviews then found real bugs, including reviews re-sending on every sync. Each fix came with a test.", hold: 4.2 },
]);
export const durationInFrames = C.durationInFrames;

type Row = { time: string; title: string; sub: string; dots?: number; dotColor?: string; strong?: boolean };

const ROWS: Row[] = [
  { time: "19:13", title: "You describe the idea", sub: "research agents", dots: 5 },
  { time: "19:21", title: "30 product questions prepared", sub: "you answer the key ones" },
  { time: "20:03", title: "A spec and shared type contracts", sub: "packages/core, written first so builders can work in parallel" },
  { time: "20:07", title: "Wave 1: four Opus 5.5 builders", sub: "typesetting · ink parsing · hub core · interpretation", dots: 4 },
  { time: "20:44", title: "Wave 2", sub: "sources and sinks · CLI + skill + GitHub workflows · Manta plugin" },
  { time: "21:28", title: "Two independent review agents", sub: "find real defects; all fixed, each with a test", dots: 2, dotColor: colors.red },
  { time: "22:06", title: "479 tests passing, typecheck clean", sub: "about 15,000 lines of TypeScript", strong: true },
];

const ROW_H = 100;
const ROW_Y0 = 8;
const TIME_W = 104;
const AXIS_X = TIME_W + 34;
const TEXT_X = AXIS_X + 36;
const PANEL = { x: 1130, y: 0, w: 598, h: 706 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  const rowAt = [c0 + 40, c1 + 10, c1 + 150, c1 + 200, c1 + 268, c2 + 12, c2 + 220];
  const panelAt = [c0 + 14, c1 + 30, c2 + 34];
  const rowY = (i: number) => ROW_Y0 + i * ROW_H;

  const axisTop = rowY(0) + 22;
  const axisBot = rowY(6) + 22;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* axis, drawn top to bottom in caption 1 (the whole afternoon) */}
      <DrawPath d={`M ${AXIS_X} ${axisTop} L ${AXIS_X} ${axisBot}`} at={c0 + 8} duration={40} color={colors.rule} width={4} linecap="butt" />
      {/* the end time, ghosted until its row arrives */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: rowY(6) + 4,
          width: TIME_W,
          textAlign: "right",
          fontFamily: fonts.mono,
          fontSize: 30,
          color: colors.inkFaint,
          opacity: fadeIn(frame, c0 + 44, 14) * fadeOut(frame, rowAt[6], 8),
        }}
      >
        22:06
      </div>

      {ROWS.map((r, i) => {
        const at = rowAt[i];
        const a = appear(frame, fps, at, { distance: 12, from: "left" });
        const y = rowY(i);
        return (
          <React.Fragment key={r.time}>
            {/* node on the axis */}
            <div
              style={{
                position: "absolute",
                left: AXIS_X - 11,
                top: y + 11,
                width: 22,
                height: 22,
                borderRadius: 11,
                background: r.strong ? colors.pen : colors.card,
                border: `3px solid ${r.strong ? colors.pen : colors.ink}`,
                boxSizing: "border-box",
                opacity: fadeIn(frame, at, 8),
              }}
            />
            <div style={{ position: "absolute", left: 0, top: y + 4, width: TIME_W, textAlign: "right", fontFamily: fonts.mono, fontSize: 30, fontWeight: 700, color: colors.red, ...a }}>
              {r.time}
            </div>
            <div style={{ position: "absolute", left: TEXT_X, top: y, width: PANEL.x - TEXT_X - 30, ...a }}>
              <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                <span style={{ fontFamily: fonts.serif, fontWeight: r.strong ? 700 : 600, fontSize: 34, lineHeight: 1.2, color: r.strong ? colors.pen : colors.ink }}>{r.title}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 6 }}>
                {r.dots !== undefined &&
                  Array.from({ length: r.dots }).map((_, k) => (
                    <span
                      key={k}
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        background: r.dotColor ?? colors.pen,
                        flex: "none",
                        ...appear(frame, fps, at + 12 + k * 6, { distance: 6, scale: true }),
                      }}
                    />
                  ))}
                <span style={{ fontFamily: fonts.serif, fontSize: type.small + 2, lineHeight: 1.25, color: colors.inkSoft, marginLeft: r.dots ? 6 : 0 }}>
                  {r.dots === 5 ? "5 " : ""}
                  {r.sub}
                </span>
              </div>
            </div>
          </React.Fragment>
        );
      })}

      {/* ---------- side panel: three states ---------- */}
      <Panel at={panelAt[0]} out={panelAt[1]} title="One afternoon" meta="29 Nov 2026">
        <div style={{ display: "flex", alignItems: "baseline", gap: 18, marginBottom: 22 }}>
          <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 64, lineHeight: 1, color: colors.pen }}>≈ 3 hours</span>
          <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft }}>19:13 → 22:06</span>
        </div>
        <Sub>Research came first: 5 agents on</Sub>
        <List
          at={panelAt[0] + 50}
          items={["device transports", "Cloudflare building blocks", "agent triggers and return paths", "content types and ink capture", "prior art"]}
        />
      </Panel>

      <Panel at={panelAt[1]} out={panelAt[2]} title="Your decisions" meta="19:21">
        <Sub>You answered the key ones:</Sub>
        <List
          at={panelAt[1] + 24}
          step={12}
          items={[
            "Dropbox is fine",
            "a plugin is welcome",
            "Done must be explicit",
            "non-agent content is in scope",
            "Notion for reading exports",
            "no Python or Docker",
            "“start building, don't stop at the spec”",
          ]}
        />
      </Panel>

      <Panel at={panelAt[2]} title="The reviews found" meta="21:28" tone="red">
        <Sub>Real bugs, including:</Sub>
        <List
          at={panelAt[2] + 30}
          step={30}
          bullet="red"
          items={["sinks re-firing on every sync after Done", "double-posting under retries", "memory blow-ups from hostile tables and images"]}
        />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            marginTop: 26,
            paddingTop: 22,
            borderTop: `1.5px solid ${colors.rule}`,
            ...appear(frame, fps, panelAt[2] + 140, { distance: 10 }),
          }}
        >
          <Box size={34} tickAt={panelAt[2] + 152} />
          <span style={{ fontFamily: fonts.serif, fontWeight: 600, fontSize: 32, color: colors.ink }}>All fixed, each with a test</span>
        </div>
      </Panel>
    </SceneFrame>
  );
};

const Panel: React.FC<{
  at: number;
  out?: number;
  title: string;
  meta: string;
  tone?: "ink" | "red";
  children: React.ReactNode;
}> = ({ at, out, title, meta, tone = "ink", children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 18, from: "left" });
  const o = (a.opacity as number) * (out === undefined ? 1 : fadeOut(frame, out - 2, 12));
  if (o <= 0.001) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: PANEL.x,
        top: PANEL.y,
        width: PANEL.w,
        height: PANEL.h,
        boxSizing: "border-box",
        padding: "28px 36px",
        borderRadius: radius.card,
        background: colors.card,
        border: `2px solid ${tone === "red" ? colors.red : colors.rule}`,
        boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
        transform: a.transform,
        opacity: o,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 20 }}>
        <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.h3, color: tone === "red" ? colors.red : colors.ink }}>{title}</span>
        <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>{meta}</span>
      </div>
      {children}
    </div>
  );
};

const Sub: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: 30, lineHeight: 1.3, color: colors.inkSoft, marginBottom: 14 }}>{children}</div>
);

const List: React.FC<{ at: number; items: string[]; step?: number; bullet?: "pen" | "red" }> = ({ at, items, step = 14, bullet = "pen" }) => {
  const frame = useCurrentFrame();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {items.map((t, i) => {
        const p = progress(frame, at + i * step, 14);
        return (
          <div key={t} style={{ display: "flex", alignItems: "baseline", gap: 16, opacity: p, transform: `translateX(${(1 - p) * 14}px)` }}>
            <span style={{ width: 12, height: 12, borderRadius: 6, background: bullet === "red" ? colors.red : colors.pen, flex: "none", transform: "translateY(-4px)" }} />
            <span style={{ fontFamily: fonts.serif, fontSize: 32, lineHeight: 1.25, color: colors.ink }}>{t}</span>
          </div>
        );
      })}
    </div>
  );
};
