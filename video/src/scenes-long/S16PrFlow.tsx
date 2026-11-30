/**
 * Chapter 16 · Using it: a PR, end to end. A swimlane across GitHub, the hub
 * and the tablet. Time runs left to right; the camera pans along the lanes as
 * the story moves on (explain-pr.yml -> tablet -> PR comment -> apply-review.yml).
 * Facts: examples/github/README.md, explain-pr.yml, apply-review.yml,
 * packages/interpret/test/__snapshots__/pr-comment.md (comment format).
 */
import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import {
  SceneFrame,
  buildCaptions,
  Chip,
  Connector,
  DoneTick,
  InkPage3,
  TabletPage,
  appear,
  easeInOut,
  fadeIn,
  fadeOut,
  smoothPath,
  DrawPath,
} from "../components";
import { colors, fonts, radius, type } from "../theme";
import { DONE_BOX, RUNNING } from "../pageGeometry";
import { Box, LaneBand, Line } from "./parts/ch16to21/ui";

export const meta = { id: "S16", chapter: "16", title: "Using it: a PR, end to end" };

export const C = buildCaptions([
  { text: "The flow that started this project: a PR is opened, and an explanation lands on your tablet.", hold: 1.4 },
  { text: "A GitHub Action has Claude Code write the explanation, with questions you can answer by ticking boxes or writing.", hold: 3.0 },
  { text: "You review with a pen and tick Done. Your feedback returns as one structured PR comment.", hold: 3.2 },
  { text: "An optional second workflow starts a fresh agent run that applies your review to the branch.", hold: 5.0 },
]);
export const durationInFrames = C.durationInFrames;

// ---------- layout (content-box px, 1728 x 720) ----------
const W = 1728;
const LABEL_W = 186;
const LX = LABEL_W + 10; // left of the lane canvas viewport
const VIEW_W = W - LX - 6;
const GH = { y: 0, h: 276 };
const HUB = { y: 288, h: 124 };
const TAB = { y: 424, h: 296 };

// tablet (canvas px)
const TAB_SCREEN = 200;
const TAB_BEZEL = Math.round(TAB_SCREEN * 0.05);
const TABLET = { x: 1290, y: TAB.y + 5, w: TAB_SCREEN + TAB_BEZEL * 2, h: Math.round((TAB_SCREEN * 4) / 3) + TAB_BEZEL * 2 };

// camera stops (canvas x at the viewport's left edge)
const PAN2 = 820;
const PAN3 = 1530;

// cards (canvas px)
const PR = { x: 14, y: 14, w: 330, h: 150 };
const PRNOTE = { x: 14, y: 176, w: 330, h: 90 };
const WF = { x: 404, y: 18, w: 400, h: 238 };
const DOC = { x: 846, y: 10, w: 684, h: 256 };
const REQ = { x: 380, y: HUB.y + 12, w: 1146, h: HUB.h - 24 };
const INK_A = { x: 1580, y: TAB.y + 30, w: 420, h: 140 };
const INK_D = { x: 2036, y: TAB.y + 30, w: 210, h: 140 };
const HUB2 = { x: 1580, y: HUB.y + 12, w: 580, h: HUB.h - 24 };
const COMMENT = { x: 1580, y: 6, w: 764, h: 264 };
const HUB3 = { x: 2240, y: HUB.y + 12, w: 560, h: HUB.h - 24 };
const APPLY = { x: 2410, y: 14, w: 580, h: 250 };
const DECISION = { x: 2330, y: TAB.y + 12, w: 640, h: 272 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);

  const pan = interpolate(frame, [c2, c2 + 50, c3, c3 + 50], [0, PAN2, PAN2, PAN3], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: easeInOut,
  });

  // caption 1
  const prAt = c0 + 14;
  const tabletAt = c0 + 70;
  const promiseAt = c0 + 40;
  // caption 2
  const wfAt = c1 + 10;
  const docAt = c1 + 56;
  const qAt = c1 + 120;
  const reqAt = c1 + 176;
  const deliverAt = c1 + 250;
  const noteAt = c1 + 290;
  // caption 3
  const inkAt = c2 + 56;
  const doneAt = c2 + 128;
  const hub2At = c2 + 160;
  const commentAt = c2 + 200;
  // caption 4
  const hub3At = c3 + 58;
  const applyAt = c3 + 104;
  const decisionAt = c3 + 200;

  const cardBase: React.CSSProperties = {
    position: "absolute",
    boxSizing: "border-box",
    borderRadius: radius.card,
    background: colors.card,
    border: `2px solid ${colors.rule}`,
    boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 10px 26px rgba(60,45,20,0.08)",
  };
  const pos = (r: { x: number; y: number; w: number; h: number }): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

  const promiseOut = fadeOut(frame, c1 + 4, 14);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ---------- lanes ---------- */}
      <LaneBand y={GH.y} h={GH.h} width={W} labelW={LABEL_W} label="GitHub" sub="the PR" at={c0} />
      <LaneBand y={HUB.y} h={HUB.h} width={W} labelW={LABEL_W} label="inkloop" sub="the hub" at={c0 + 6} />
      <LaneBand y={TAB.y} h={TAB.h} width={W} labelW={LABEL_W} label="Manta" sub="you, with a pen" at={c0 + 12} />

      {/* ---------- panning canvas ---------- */}
      <div
        style={{
          position: "absolute",
          left: LX,
          top: 0,
          width: VIEW_W,
          height: 720,
          overflow: "hidden",
          WebkitMaskImage: `linear-gradient(to right, rgba(0,0,0,${pan > 1 ? 0 : 1}) 0px, black ${pan > 1 ? 150 : 1}px)`,
          maskImage: `linear-gradient(to right, rgba(0,0,0,${pan > 1 ? 0 : 1}) 0px, black ${pan > 1 ? 150 : 1}px)`,
        }}
      >
        <div style={{ position: "absolute", left: 0, top: 0, width: 3000, height: 720, transform: `translateX(${-pan}px)` }}>
          {/* ===== caption 1: PR opened ... lands on the tablet ===== */}
          <div style={{ ...cardBase, ...pos(PR), padding: "18px 24px", border: `2.5px solid ${colors.ink}`, ...appear(frame, fps, prAt, { distance: 14 }) }}>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>GitHub PR #12</div>
            <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 40, lineHeight: 1.15, color: colors.ink, marginTop: 6 }}>PR opened</div>
            <div style={{ fontFamily: fonts.serif, fontSize: type.small + 2, color: colors.inkSoft }}>not a draft</div>
          </div>

          {/* the promise: a dashed arc straight to the tablet, replaced by the real steps in caption 2 */}
          <div style={{ opacity: promiseOut }}>
            <DrawPath
              d={smoothPath([
                [PR.x + PR.w * 0.55, PR.y + PR.h + 8],
                [PR.x + 300, TAB.y + 120],
                [760, TAB.y + 170],
                [TABLET.x - 24, TAB.y + 150],
              ])}
              at={promiseAt}
              duration={34}
              color={colors.pen}
              width={4}
              dashed
            />
            <DrawPath
              d={`M ${TABLET.x - 44} ${TAB.y + 136} L ${TABLET.x - 22} ${TAB.y + 150} L ${TABLET.x - 44} ${TAB.y + 166}`}
              at={promiseAt + 30}
              duration={6}
              color={colors.pen}
              width={4}
            />
            <div
              style={{
                position: "absolute",
                left: 560,
                top: TAB.y + 190,
                fontFamily: fonts.hand,
                fontWeight: 700,
                fontSize: 46,
                color: colors.pen,
                opacity: fadeIn(frame, promiseAt + 16, 14),
                transform: "rotate(-2deg)",
              }}
            >
              an explanation, minutes later
            </div>
          </div>

          {/* tablet */}
          <div style={{ position: "absolute", left: TABLET.x, top: TABLET.y, ...appear(frame, fps, tabletAt, { distance: 16 }) }}>
            <TabletPage page={3} width={TAB_SCREEN} device>
              <InkPage3 at={inkAt} width={18} />
              <DoneTick at={doneAt} width={18} />
            </TabletPage>
          </div>

          {/* ===== caption 2: the Action writes it, POSTs it, the hub delivers it ===== */}
          <Connector from={[PR.x + PR.w + 8, WF.y + 64]} to={[WF.x - 10, WF.y + 64]} at={wfAt} duration={14} />
          <div style={{ ...cardBase, ...pos(WF), padding: "18px 24px", ...appear(frame, fps, wfAt + 6, { distance: 14 }) }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
              <span style={{ fontFamily: fonts.mono, fontWeight: 700, fontSize: 30, color: colors.ink }}>explain-pr.yml</span>
            </div>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, marginTop: 2 }}>GitHub Action</div>
            <Line at={wfAt + 26} style={{ fontFamily: fonts.serif, fontSize: 30, lineHeight: 1.3, color: colors.ink, marginTop: 16 }}>
              runs <b>Claude Code</b>
              <br />
              with a full checkout,
              <br />
              writes the explanation
            </Line>
          </div>

          <Connector from={[WF.x + WF.w + 8, WF.y + 64]} to={[DOC.x - 10, WF.y + 64]} at={docAt - 6} duration={12} />
          <div style={{ ...cardBase, ...pos(DOC), padding: "16px 24px", ...appear(frame, fps, docAt, { distance: 14 }) }}>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>explainer.md</div>
            <div style={{ display: "flex", gap: 28, marginTop: 8 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, width: 262 }}>
                {["# Summary", "## How it works", "## Risk areas", "## Questions"].map((h, i) => (
                  <Line key={h} at={docAt + 14 + i * 12} from="left" style={{ fontFamily: fonts.mono, fontSize: 27, lineHeight: 1.3, color: i === 3 ? colors.pen : colors.ink, fontWeight: i === 3 ? 700 : 400 }}>
                    {h}
                  </Line>
                ))}
              </div>
              {/* a question as the prompt in explain-pr.yml asks for it */}
              <div style={{ width: 340, ...appear(frame, fps, qAt, { distance: 10 }) }}>
                <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.small, lineHeight: 1.25, color: colors.ink }}>
                  1. Should the retry limit be configurable?
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontFamily: fonts.serif, fontSize: type.small, color: colors.ink }}>
                  <Box size={24} /> Yes <span style={{ width: 10 }} /> <Box size={24} /> No
                </div>
                <div style={{ marginTop: 10, height: 44, border: `2px solid ${colors.ink}`, borderRadius: 4, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 16px, ${colors.rule} 16px 18px)` }} />
              </div>
            </div>
          </div>

          {/* POST to the hub */}
          <Connector from={[WF.x + 150, WF.y + WF.h + 4]} to={[WF.x + 150, REQ.y - 4]} at={reqAt - 10} duration={10} color={colors.ink} />
          <div
            style={{
              ...cardBase,
              ...pos(REQ),
              padding: "10px 22px",
              border: `2px solid ${colors.ink}`,
              display: "grid",
              gridTemplateColumns: "488px 1fr",
              rowGap: 4,
              columnGap: 30,
              alignContent: "center",
              ...appear(frame, fps, reqAt, { distance: 12 }),
            }}
          >
            {[
              ["POST /v1/items", colors.ink, 700],
              ["context: {repo, pr}", colors.inkSoft, 400],
              ['reply_to: ["github_pr_comment"]', colors.pen, 500],
              ["Idempotency-Key: repo + PR + head SHA", colors.red, 500],
            ].map(([t, c, w], i) => (
              <Line key={i} at={reqAt + 10 + i * 12} from="left" style={{ fontFamily: fonts.mono, fontSize: type.small, lineHeight: 1.3, color: c as string, fontWeight: w as number, whiteSpace: "nowrap" }}>
                {t}
              </Line>
            ))}
          </div>

          {/* hub -> tablet */}
          <Connector from={[TABLET.x + 40, REQ.y + REQ.h + 4]} to={[TABLET.x + 40, TABLET.y - 4]} at={deliverAt} duration={10} color={colors.ink} />
          <div style={{ position: "absolute", left: TABLET.x - 28, top: TAB.y + 104, transform: "translateX(-100%)", textAlign: "right", opacity: fadeOut(frame, c2, 14) }}>
            <div style={appear(frame, fps, deliverAt + 10, { distance: 12, from: "right" })}>
              <div style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.ink, whiteSpace: "nowrap" }}>PR #12 &lt;title&gt; [a1b2c3].pdf</div>
              <div style={{ fontFamily: fonts.serif, fontSize: type.small + 2, color: colors.inkSoft, marginTop: 8 }}>appears in the Inkloop folder, minutes later</div>
            </div>
          </div>

          {/* the workflow records the item id on the PR */}
          <Connector from={[WF.x + 60, REQ.y - 4]} to={[PRNOTE.x + PRNOTE.w + 6, PRNOTE.y + 60]} at={noteAt - 10} duration={12} color={colors.inkSoft} width={2.5} />
          <div style={{ ...cardBase, ...pos(PRNOTE), padding: "12px 20px", ...appear(frame, fps, noteAt, { distance: 10 }) }}>
            <div style={{ fontFamily: fonts.serif, fontSize: type.small, lineHeight: 1.2, color: colors.inkSoft }}>PR comment records</div>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, lineHeight: 1.2, color: colors.ink, marginTop: 6 }}>itm_… · doc a1b2c3</div>
          </div>

          {/* ===== caption 3: pen review, Done, one structured comment ===== */}
          <InkInset view={{ x: 110, y: 200, w: 1420, h: 474 }} rect={INK_A} at={inkAt - 14} label="write an answer">
            <InkPage3 at={inkAt} />
          </InkInset>
          <InkInset view={{ x: DONE_BOX.x - 210, y: DONE_BOX.y - 60, w: 340, h: 212 }} rect={INK_D} at={inkAt - 8} label="tick Done">
            <DoneTick at={doneAt} />
          </InkInset>

          <Connector from={[INK_D.x + 70, INK_D.y - 6]} to={[INK_D.x + 70, HUB2.y + HUB2.h + 4]} at={hub2At - 12} duration={10} color={colors.pen} />
          <div
            style={{
              ...cardBase,
              ...pos(HUB2),
              padding: "10px 22px",
              border: `2px solid ${colors.pen}`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 4,
              ...appear(frame, fps, hub2At, { distance: 12 }),
            }}
          >
            <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.2, color: colors.ink }}>interprets the ink, then its sink</div>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, lineHeight: 1.2, color: colors.pen, fontWeight: 500 }}>github_pr_comment posts it</div>
          </div>

          <Connector from={[HUB2.x + 300, HUB2.y - 4]} to={[HUB2.x + 300, COMMENT.y + COMMENT.h + 4]} at={commentAt - 10} duration={8} color={colors.pen} />
          <PrComment at={commentAt} rect={COMMENT} />

          {/* ===== caption 4: optional apply-review.yml ===== */}
          <Connector from={[HUB2.x + HUB2.w + 6, HUB2.y + HUB2.h / 2]} to={[HUB3.x - 8, HUB3.y + HUB3.h / 2]} at={hub3At - 14} duration={12} color={colors.inkSoft} width={2.5} />
          <div
            style={{
              ...cardBase,
              ...pos(HUB3),
              padding: "10px 22px",
              border: `2px dashed ${colors.inkSoft}`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 4,
              ...appear(frame, fps, hub3At, { distance: 12 }),
            }}
          >
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, lineHeight: 1.2, color: colors.ink, fontWeight: 500 }}>optional sink: github_dispatch</div>
            <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.2, color: colors.inkSoft }}>repository_dispatch with the item id</div>
          </div>
          <Connector from={[HUB3.x + 420, HUB3.y - 4]} to={[HUB3.x + 420, APPLY.y + APPLY.h + 4]} at={applyAt - 10} duration={8} color={colors.ink} />
          <div style={{ ...cardBase, ...pos(APPLY), padding: "18px 24px", border: `2px dashed ${colors.ink}`, ...appear(frame, fps, applyAt, { distance: 14 }) }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontFamily: fonts.mono, fontWeight: 700, fontSize: 30, color: colors.ink }}>apply-review.yml</span>
              <Chip tone="faint">optional</Chip>
            </div>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, marginTop: 2 }}>a fresh Claude Code run</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 14 }}>
              {["downloads the review", "addresses it on the PR branch", "commits, pushes, comments"].map((t, i) => (
                <Line key={t} at={applyAt + 18 + i * 14} from="left" style={{ fontFamily: fonts.serif, fontSize: 29, lineHeight: 1.2, color: colors.ink }}>
                  · {t}
                </Line>
              ))}
            </div>
          </div>

          {/* decision note */}
          <div
            style={{
              ...cardBase,
              ...pos(DECISION),
              padding: "18px 26px",
              background: colors.card,
              border: `2px dashed ${colors.red}`,
              ...appear(frame, fps, decisionAt, { distance: 14 }),
            }}
          >
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, fontWeight: 700, color: colors.red, letterSpacing: "0.04em" }}>DECISION</div>
            <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 31, lineHeight: 1.22, color: colors.ink, marginTop: 8 }}>
              Why a GitHub Action, not a webhook into the hub?
            </div>
            <Line at={decisionAt + 24} style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.3, color: colors.inkSoft, marginTop: 10 }}>
              The agent gets a full checkout, and the hub stays a simple authenticated submit endpoint.
            </Line>
          </div>
        </div>
      </div>
    </SceneFrame>
  );
};

/** Magnified view of part of page 3, with the same ink as the tablet. */
const InkInset: React.FC<{
  view: { x: number; y: number; w: number; h: number };
  rect: { x: number; y: number; w: number; h: number };
  at: number;
  label: string;
  children: React.ReactNode;
}> = ({ view, rect, at, label, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: rect.x, top: rect.y, ...appear(frame, fps, at, { distance: 12 }) }}>
      <TabletPage page={3} width={rect.w} height={rect.h} view={view} style={{ borderRadius: 6 }}>
        {children}
      </TabletPage>
      <div style={{ marginTop: 14, fontFamily: fonts.hand, fontWeight: 700, fontSize: 40, lineHeight: 1, color: colors.pen, opacity: fadeIn(frame, at + 10, 12) }}>{label}</div>
    </div>
  );
};

/** A paper-styled drawing of the hub's PR comment (format: pr-comment.md snapshot). */
const PrComment: React.FC<{ at: number; rect: { x: number; y: number; w: number; h: number } }> = ({ at, rect }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const row = (i: number) => at + 18 + i * 14;
  const link = <span style={{ color: colors.pen, textDecoration: "underline", textUnderlineOffset: 4 }}>crop</span>;
  const lineStyle: React.CSSProperties = { fontFamily: fonts.serif, fontSize: 27, lineHeight: 1.3, color: colors.ink, whiteSpace: "nowrap" };
  return (
    <div
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        boxSizing: "border-box",
        borderRadius: radius.card,
        background: colors.card,
        border: `2.5px solid ${colors.pen}`,
        boxShadow: `0 0 0 6px ${colors.penSoft}, 0 10px 26px rgba(60,45,20,0.08)`,
        padding: "14px 24px",
        overflow: "hidden",
        ...appear(frame, fps, at, { distance: 14 }),
      }}
    >
      <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, borderBottom: `1.5px solid ${colors.rule}`, paddingBottom: 6 }}>
        GitHub PR #12 · comment from the hub
      </div>
      <Line at={row(0)} style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 29, lineHeight: 1.3, color: colors.ink, marginTop: 6 }}>
        Handwritten review: PR #12 …
      </Line>
      <Line at={row(1)} style={{ ...lineStyle, fontFamily: fonts.mono, fontSize: type.small }}>
        <b>a1</b> · L13-L17 · circled → question
      </Line>
      <Line at={row(2)} style={{ ...lineStyle, borderLeft: `4px solid ${colors.rule}`, paddingLeft: 14, color: colors.inkSoft }}>
        (default 90 s)
      </Line>
      <Line at={row(3)} style={lineStyle}>
        <b>Note:</b> {RUNNING.a1Note} · {link}
      </Line>
      <Line at={row(4)} style={{ ...lineStyle, fontSize: 26, color: colors.inkSoft }}>
        Which debounce window…? <span style={{ color: colors.ink }}>{RUNNING.answer}</span> · {link}
      </Line>
    </div>
  );
};
