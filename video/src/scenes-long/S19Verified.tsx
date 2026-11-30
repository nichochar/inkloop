/**
 * Chapter 19 · What is verified, and what is not. A two-column ledger:
 * "Verified locally" (ticks) and "Not yet" (open boxes). Wording follows the
 * table in docs/setup.md "What is verified, and what is not" exactly; nothing
 * here is softened or rounded up.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Connector, Ledger, PenBox, appear, fadeIn } from "../components";
import { colors, fonts, radius, type } from "../theme";

export const meta = { id: "S19", chapter: "19", title: "What is verified, and what is not" };

export const C = buildCaptions([
  { text: "Be clear about the state: built and tested locally, not deployed.", hold: 3 },
  { text: "Nothing has run against your real Manta, your Dropbox, or a live model API.", hold: 5 },
  { text: "So the first real document will find things. That is expected, and the setup guide is ordered to surface them one at a time.", hold: 6 },
]);
export const durationInFrames = C.durationInFrames;

const LEFT = { x: 0, w: 790 };
const RIGHT = { x: 880, w: 848 };
const ROWS_Y = 88;
const SIZE = 32;

const Detail: React.FC<{ children: React.ReactNode }> = ({ children }) => <span style={{ fontSize: type.small }}>{children}</span>;

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  const leftAt = c0 + 6;
  const rightAt = c0 + 118;
  const setupAt = c2 + 96;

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
              at: leftAt + 18,
              state: "tick",
              text: "479 tests pass",
              detail: <Detail>including an end-to-end suite: submit → typeset → synthetic ink → review → sinks</Detail>,
            },
            {
              at: leftAt + 44,
              state: "tick",
              text: "Typst WASM typesetting runs in the local Workers runtime",
              detail: <Detail>7 pages in about 0.25 s, warm</Detail>,
            },
            {
              at: leftAt + 70,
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
              at: rightAt + 16,
              state: "open",
              text: <b>Nothing is deployed</b>,
              detail: <Detail>so the cold start on Cloudflare's network is unmeasured</Detail>,
            },
            {
              at: c1 + 14,
              state: "open",
              text: "No sidecar from your own tablet yet",
              detail: <Detail>ink thresholds are tuned on synthetic strokes only</Detail>,
            },
            {
              at: c1 + 44,
              state: "open",
              text: "The plugin has never run on a Manta",
              detail: <Detail>its logic is unit-tested</Detail>,
            },
            {
              at: c1 + 92,
              state: "open",
              text: "Dropbox, GitHub, Notion, email",
              detail: <Detail>tested against fakes of each API</Detail>,
            },
            {
              at: c1 + 140,
              state: "open",
              text: "No live model call has been made",
              detail: <Detail>no API keys on the build machine; request shapes tested against fakes</Detail>,
            },
            {
              at: c2 + 14,
              state: "open",
              text: "Known gaps in typesetting",
              detail: <Detail>CJK, Arabic and Hebrew print as boxes; math prints literally; diagrams print as code</Detail>,
            },
          ]}
        />
      </div>

      {/* ---------- caption 3: the setup guide ---------- */}
      <div
        style={{
          position: "absolute",
          left: LEFT.x,
          top: 478,
          width: LEFT.w - 40,
          boxSizing: "border-box",
          padding: "22px 30px",
          borderRadius: radius.card,
          background: colors.card,
          border: `2px solid ${colors.rule}`,
          boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
          ...appear(frame, fps, setupAt, { distance: 16 }),
        }}
      >
        <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>docs/setup.md · First run, in this order</div>
        <div style={{ fontFamily: fonts.serif, fontSize: 32, lineHeight: 1.3, color: colors.ink, marginTop: 10 }}>
          Ordered to surface them one at a time:
        </div>
        <div style={{ fontFamily: fonts.serif, fontSize: 28, color: colors.inkSoft, marginTop: 8 }}>send → annotate → compare → keep the ink</div>
      </div>
      {/* the whole "Not yet" column is what the first real document will test */}
      <PenBox x={RIGHT.x - 28} y={74} w={RIGHT.w + 24} h={636} at={c2 + 44} duration={34} color={colors.red} width={3.5} />
      <Connector from={[LEFT.w - 30, 560]} to={[RIGHT.x - 36, 560]} at={setupAt + 24} duration={12} color={colors.red} width={3} />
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
