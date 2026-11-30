/**
 * Chapter 20 · Your next steps. A numbered checklist that builds down the
 * screen (docs/setup.md, in its order), and a pointer card with where to look.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Callout, HandNote, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius, type } from "../theme";

export const meta = { id: "S20", chapter: "20", title: "Your next steps" };

export const C = buildCaptions([
  { text: "To take it live, follow docs/setup.md: Cloudflare resources, secrets, config, email routing.", hold: 4.6 },
  { text: "Then send one short document, mark it up, and tick Done.", hold: 4.4 },
  { text: "The first real ink file from your tablet is the most valuable thing you can bring back.", hold: 5 },
]);
export const durationInFrames = C.durationInFrames;

const M: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.ink, whiteSpace: "nowrap" }}>{children}</span>
);

type Step = { title: React.ReactNode; detail: React.ReactNode };

const STEPS: Step[] = [
  {
    title: "Create the Cloudflare resources; deploy press, then hub",
    detail: (
      <>
        D1 <M>inkloop</M>, R2 <M>inkloop-artifacts</M>, queues <M>inkloop-jobs</M> + <M>inkloop-jobs-dlq</M>
      </>
    ),
  },
  {
    title: "Set the hub's secrets",
    detail: (
      <>
        admin token, signing key, Dropbox, model keys, GitHub, Notion; <M>inkloop dropbox-auth</M> mints the Dropbox token
      </>
    ),
  },
  {
    title: (
      <>
        Fill in <span style={{ fontFamily: fonts.mono, fontSize: 31 }}>INKLOOP_CONFIG</span>; enable Email Routing
      </>
    ),
    detail: (
      <>
        for <M>in@inkloop.nicholascharriere.com</M>
      </>
    ),
  },
  {
    title: "On the Manta, sync the Inkloop folder",
    detail: (
      <>
        add <M>/Supernote/Document/Inkloop</M> to the Dropbox folders to sync
      </>
    ),
  },
  {
    title: "Send a short markdown file",
    detail: "annotate it, tick Done, sync; compare the review with what you wrote",
  },
  {
    title: (
      <>
        Keep that first real <span style={{ fontFamily: fonts.mono, fontSize: 31 }}>.pdf.mark</span>
      </>
    ),
    detail: "it is the fixture for tuning the ink thresholds",
  },
];

const LIST_W = 1150;
const ROW_YS = [0, 112, 262, 374, 486, 598];
const CARD = { x: 1214, y: 0, w: 514, h: 640 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  const stepAt = [c0 + 24, c0 + 96, c0 + 168, c1 + 6, c1 + 56, c2 + 10];
  const pointerAt = [c0 + 10, c0 + 230, c0 + 256, c1 + 90];

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {STEPS.map((s, i) => {
        const at = stepAt[i];
        // the newest row is "current" until the next one arrives
        const next = stepAt[i + 1] ?? 1e6;
        const current = progress(frame, at, 10) * (1 - progress(frame, next, 10));
        const isLast = i === STEPS.length - 1;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: 0,
              top: ROW_YS[i],
              width: LIST_W,
              display: "flex",
              gap: 26,
              ...appear(frame, fps, at, { distance: 14, from: "left" }),
            }}
          >
            <div
              style={{
                width: 50,
                height: 50,
                flex: "none",
                borderRadius: 25,
                boxSizing: "border-box",
                border: `3px solid ${isLast || current > 0.5 ? colors.pen : colors.ink}`,
                background: current > 0.5 || (isLast && frame >= at) ? colors.pen : colors.card,
                color: current > 0.5 || (isLast && frame >= at) ? colors.card : colors.ink,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: fonts.mono,
                fontWeight: 700,
                fontSize: 28,
              }}
            >
              {i + 1}
            </div>
            <div style={{ paddingTop: 4 }}>
              <div style={{ fontFamily: fonts.serif, fontWeight: 600, fontSize: 34, lineHeight: 1.2, color: colors.ink }}>{s.title}</div>
              <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.35, color: colors.inkSoft, marginTop: 4 }}>{s.detail}</div>
            </div>
          </div>
        );
      })}

      {/* the step that matters most */}
      <Callout x={-12} y={ROW_YS[5] - 10} w={LIST_W - 260} h={108} at={c2 + 46} color={colors.pen} width={3.5} pad={4} />
      <HandNote x={LIST_W - 250} y={ROW_YS[5] + 12} text={"bring this\nback"} size={46} at={c2 + 70} rotate={-4} />

      {/* ---------- pointers ---------- */}
      <div
        style={{
          position: "absolute",
          left: CARD.x,
          top: CARD.y,
          width: CARD.w,
          height: CARD.h,
          boxSizing: "border-box",
          padding: "28px 32px",
          borderRadius: radius.card,
          background: colors.card,
          border: `2px solid ${colors.rule}`,
          boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
          ...appear(frame, fps, pointerAt[0], { distance: 16 }),
        }}
      >
        <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.h3, color: colors.ink, marginBottom: 24 }}>Where to look</div>
        <Pointer at={pointerAt[0] + 14} path="docs/setup.md" what="this checklist, step by step" strong />
        <Pointer at={pointerAt[1]} path="docs/spec.md" what="the design" />
        <Pointer at={pointerAt[2]} path="apps/plugin/README.md" what="the device test checklist for the plugin" />
        <div
          style={{
            marginTop: 30,
            paddingTop: 24,
            borderTop: `1.5px solid ${colors.rule}`,
            opacity: fadeIn(frame, pointerAt[3], 14),
          }}
        >
          <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.35, color: colors.inkSoft }}>
            All of it is on branch <M>hub-rebuild</M>, not yet merged into <M>main</M>.
          </div>
        </div>
      </div>
    </SceneFrame>
  );
};

const Pointer: React.FC<{ at: number; path: string; what: string; strong?: boolean }> = ({ at, path, what, strong }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ marginBottom: 24, ...appear(frame, fps, at, { distance: 10 }) }}>
      <div style={{ fontFamily: fonts.mono, fontSize: 28, fontWeight: strong ? 700 : 500, color: strong ? colors.pen : colors.ink }}>{path}</div>
      <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.3, color: colors.inkSoft, marginTop: 4 }}>{what}</div>
    </div>
  );
};
