/**
 * Chapter 19 · What is verified, and what is not. A two-column ledger:
 * "Verified locally" (ticks) and "Not yet" (open boxes). Wording follows the
 * table in docs/setup.md "What is verified, and what is not" exactly; nothing
 * here is softened or rounded up.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Ledger, PenBox, appear, fadeIn } from "../components";
import { lines } from "../narration";
import { colors, fonts, type } from "../theme";

export const meta = { id: "S19", chapter: "19", title: "What is verified, and what is not" };

// Line 1 holds 1 s so the full ledger can be read once it is complete.
export const C = buildCaptions(lines("S19", [0, 1]), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

const LEFT = { x: 0, w: 790 };
const RIGHT = { x: 880, w: 848 };
const ROWS_Y = 88;
const SIZE = 32;

const Detail: React.FC<{ children: React.ReactNode }> = ({ children }) => <span style={{ fontSize: type.small }}>{children}</span>;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1] = [0, 1].map(C.cue);

  // line 0: "479 tests pass locally" (~2.1 s), "but nothing is deployed" (~4.7 s)
  const leftAt = c0 + 4;
  const testsAt = c0 + 52;
  const rightAt = c0 + 118;
  const deployedAt = c0 + 136;
  // line 1: "your real Manta" (~1 s), "your Dropbox" (~2 s), "a live model API" (~3 s),
  // "So the first real document will find things" (~5.6 s)
  const mantaAt = c1 + 8;
  const dropboxAt = c1 + 54;
  const modelAt = c1 + 86;
  const gapsAt = c1 + 120;
  const findAt = c1 + 166;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ---------- column heads ---------- */}
      <Head x={LEFT.x} w={LEFT.w} at={leftAt} title="Verified locally" sub="on the build machine" color={colors.pen} />
      <Head x={RIGHT.x} w={RIGHT.w} at={rightAt} title="Not yet" sub="not run for real, or known gaps" color={colors.red} />

      {/* divider */}
      <div
        style={{
          position: "absolute",
          left: (LEFT.x + LEFT.w + RIGHT.x) / 2,
          top: 0,
          width: 2,
          height: 700,
          background: colors.rule,
          opacity: fadeIn(frame, rightAt - 10, 16),
        }}
      />

      {/* ---------- verified ---------- */}
      <div style={{ position: "absolute", left: LEFT.x, top: ROWS_Y, width: LEFT.w }}>
        <Ledger
          size={SIZE}
          gap={22}
          rows={[
            {
              at: testsAt,
              state: "tick",
              text: "479 tests pass",
              detail: <Detail>including an end-to-end suite: submit → typeset → synthetic ink → review → sinks</Detail>,
            },
            {
              at: testsAt + 22,
              state: "tick",
              text: "Typst WASM typesetting runs in the local Workers runtime",
              detail: <Detail>7 pages in about 0.25 s, warm</Detail>,
            },
            {
              at: testsAt + 40,
              state: "tick",
              text: ".mark parser is pixel-identical to supernotelib",
              detail: <Detail>66 pages from 30 public device files, including Manta files</Detail>,
            },
          ]}
        />
      </div>

      {/* ---------- not yet ---------- */}
      <div style={{ position: "absolute", left: RIGHT.x, top: ROWS_Y, width: RIGHT.w }}>
        <Ledger
          size={SIZE}
          gap={12}
          color={colors.red}
          rows={[
            {
              at: deployedAt,
              state: "open",
              text: <b>Nothing is deployed</b>,
              detail: <Detail>so the cold start on Cloudflare's network is unmeasured</Detail>,
            },
            {
              at: mantaAt,
              state: "open",
              text: "No sidecar from your own tablet yet",
              detail: <Detail>ink thresholds are tuned on synthetic strokes only</Detail>,
            },
            {
              at: mantaAt + 20,
              state: "open",
              text: "The plugin has never run on a Manta",
              detail: <Detail>its logic is unit-tested</Detail>,
            },
            {
              at: dropboxAt,
              state: "open",
              text: "Dropbox, GitHub, Notion, email",
              detail: <Detail>tested against fakes of each API</Detail>,
            },
            {
              at: modelAt,
              state: "open",
              text: "No live model call has been made",
              detail: <Detail>no API keys on the build machine; request shapes tested against fakes</Detail>,
            },
            {
              at: gapsAt,
              state: "open",
              text: "Known gaps in typesetting",
              detail: <Detail>CJK, Arabic and Hebrew print as boxes; math prints literally; diagrams print as code</Detail>,
            },
          ]}
        />
      </div>

      {/* the whole "Not yet" column is what the first real document will test */}
      <PenBox x={RIGHT.x - 28} y={74} w={RIGHT.w + 24} h={636} at={findAt} duration={30} color={colors.red} width={3.5} />
    </SceneFrame>
  );
};

const Head: React.FC<{ x: number; w: number; at: number; title: string; sub: string; color: string }> = ({ x, w, at, title, sub, color }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: x, top: 0, width: w, display: "flex", alignItems: "baseline", gap: 20, ...appear(frame, fps, at, { distance: 12 }) }}>
      <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 50, lineHeight: 1.1, color }}>{title}</span>
      <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small + 2, color: colors.inkSoft }}>{sub}</span>
    </div>
  );
};
