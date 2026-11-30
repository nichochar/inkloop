/**
 * Chapter 20 · Your next steps. A numbered checklist that builds down the
 * screen (docs/setup.md, in its order), and a pointer card with where to look.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Callout, HandNote, appear, fadeIn, progress } from "../components";
import { lines } from "../narration";
import { colors, fonts, radius, type } from "../theme";

export const meta = { id: "S20", chapter: "20", title: "Your next steps" };

// Line 1 holds 0.8 s so the finished checklist can be read.
export const C = buildCaptions(lines("S20", [0, 0.8]), { leadIn: 0.5, leadOut: 0.7 });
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
  const [c0, c1] = [0, 1].map(C.cue);

  // line 0: "follow the setup guide" (~1.3 s), "Cloudflare resources" (~3 s),
  // "secrets" (~4.5 s), "config, and email routing" (~5.4 s)
  // line 1: "Then send one short document" (0 s), "That first real ink file" (~4.1 s),
  // "the most valuable thing you can bring back" (~5.7 s)
  const stepAt = [c0 + 80, c0 + 126, c0 + 154, c0 + 212, c1 + 2, c1 + 116];
  const pointerAt = [c0 + 22, c1 + 40, c1 + 56, c1 + 76];
  const calloutAt = c1 + 138;
  const noteAt = c1 + 174;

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
      <Callout x={-12} y={ROW_YS[5] - 10} w={LIST_W - 260} h={108} at={calloutAt} color={colors.pen} width={3.5} pad={4} />
      <HandNote x={LIST_W - 250} y={ROW_YS[5] + 12} text={"bring this\nback"} size={46} at={noteAt} rotate={-4} />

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
