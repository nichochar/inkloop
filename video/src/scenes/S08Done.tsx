/**
 * Chapter 08 · Done is explicit. The state diagram annotating -> done ->
 * reviewed with ink that is only stored; the three ways to say Done; and the
 * edge-not-level rule after a review exists.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, DoneTick, DrawPath, HandNote, Node, TabletPage, Terminal, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius } from "../theme";
import { lines } from "../narration";
import { DeviceButton, DocIcon, Mark, Phase } from "./parts/ch04to09/helpers";

export const meta = { id: "S08", chapter: "08", title: "Done is explicit" };

export const C = buildCaptions(lines("S08"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// state diagram (top band)
const ST = { y: 20, h: 96 };
const N_ANN = { x: 120, w: 330 };
const N_DONE = { x: 700, w: 250 };
const N_REV = { x: 1200, w: 330 };
const FOOTER_VIEW = { x: 1150, y: 2385, w: 700, h: 170 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);
  // line 1: the first card's Done box is ticked on "tick the box"
  const doneEdgeAt = c1 + 66;
  // line 2: "After a review exists"
  const revActive = frame >= c2 + 14;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="done" track={C}>
      {/* ============ state diagram (whole scene) ============ */}
      <Node x={N_ANN.x} y={ST.y} w={N_ANN.w} h={ST.h} label="annotating" mono size={34} at={c0 + 2} active={frame < doneEdgeAt} />
      <Node x={N_DONE.x} y={ST.y} w={N_DONE.w} h={ST.h} label="done" mono size={34} at={c0 + 8} active={frame >= doneEdgeAt && !revActive} />
      <Node x={N_REV.x} y={ST.y} w={N_REV.w} h={ST.h} label="reviewed" mono size={34} at={c0 + 14} active={revActive} />
      <Connector from={[N_ANN.x + N_ANN.w + 10, ST.y + ST.h / 2]} to={[N_DONE.x - 10, ST.y + ST.h / 2]} at={c0 + 10} duration={14} color={colors.pen} width={3.5} label={<span style={{ color: colors.pen, fontWeight: 700 }}>Done</span>} labelOffset={[0, -30]} />
      <Connector from={[N_DONE.x + N_DONE.w + 10, ST.y + ST.h / 2]} to={[N_REV.x - 10, ST.y + ST.h / 2]} at={c0 + 16} duration={14} label="interpret" labelOffset={[0, -30]} />
      <div style={{ position: "absolute", left: 0, right: 0, top: ST.y + ST.h + 40, height: 2, background: colors.rule, opacity: fadeIn(frame, c0 + 16, 12) }} />

      {/* line 0: ink without Done is stored, nothing interpreted or sent */}
      <Phase from={0} to={c1 - 4}>
        <InkWithoutDone at={c0 + 40} />
      </Phase>

      {/* line 1: three triggers */}
      <Phase from={c1} to={c2 - 4}>
        <Triggers at={c1} />
      </Phase>

      {/* line 2: edge, not level */}
      <Phase from={c2}>
        <EdgeTimeline at={c2 + 4} />
      </Phase>
    </SceneFrame>
  );
};

/* ------------------------------------------------------------------ */

const InkWithoutDone: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const top = 200;
  return (
    <>
      <div style={{ position: "absolute", left: 0, top, fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.ink, ...appear(frame, fps, at, { distance: 10 }) }}>Ink arrives, no Done yet</div>
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ position: "absolute", left: 0, top: top + 70 + i * 74, display: "flex", alignItems: "center", gap: 18, ...appear(frame, fps, at + 8 + i * 14, { distance: 12, from: "left" }) }}>
          <DocIcon size={40} color={colors.pen} />
          <span style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.inkSoft, width: 160 }}>sync {i + 1}</span>
          <Mark kind="tick" size={32} p={progress(frame, at + 18 + i * 14, 10)} />
          <span style={{ fontFamily: fonts.serif, fontSize: 32, color: colors.ink }}>ink stored</span>
          <span style={{ marginLeft: 12 }}>
            <Chip tone="pen">annotating</Chip>
          </span>
        </div>
      ))}
      {/* arrow up to the annotating node */}
      <Connector from={[N_ANN.x + N_ANN.w / 2 + 300, top + 70]} to={[N_ANN.x + N_ANN.w / 2 + 40, ST.y + ST.h + 8]} at={at + 56} duration={14} color={colors.pen} width={2.5} bend={0.15} />
      {/* right: what does not happen */}
      <div style={{ position: "absolute", left: 980, top, width: 748 }}>
        <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.inkSoft, ...appear(frame, fps, at + 84, { distance: 10 }) }}>Meanwhile</div>
        {["interpret: not started", "sinks: nothing sent"].map((t, i) => (
          <div key={t} style={{ marginTop: i === 0 ? 30 : 22, display: "flex", alignItems: "center", gap: 18, ...appear(frame, fps, at + 96 + i * 24, { distance: 10, from: "left" }) }}>
            <Mark kind="cross" size={34} p={progress(frame, at + 106 + i * 24, 10)} />
            <span style={{ fontFamily: fonts.mono, fontSize: 30, color: colors.inkSoft }}>{t}</span>
          </div>
        ))}
        <HandNote x={0} y={200} text={"waits for Done, for hours or days  "} size={44} at={at + 138} duration={30} color={colors.red} rotate={-2} />
      </div>
    </>
  );
};

/** Card offsets from the line's start: "tick the box", "press the plugin button", "run inkloop done". */
const CARD_AT = [40, 104, 154];

const Triggers: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const W = 540;
  const GAP = (1728 - 3 * W) / 2;
  const top = 216;
  const H = 350;
  const cards: { label: React.ReactNode; body: React.ReactNode }[] = [
    {
      label: <>tick the Done box on any page</>,
      body: (
        <TabletPage page={3} width={W - 60} height={Math.round(((W - 60) * FOOTER_VIEW.h) / FOOTER_VIEW.w)} view={FOOTER_VIEW}>
          <DoneTick at={at + CARD_AT[0] + 24} width={14} />
        </TabletPage>
      ),
    },
    {
      label: <>press the plugin's Done button</>,
      body: (
        <div style={{ display: "flex", justifyContent: "center", paddingTop: 30 }}>
          <DeviceButton label="Done" size={44} pressed={progress(frame, at + CARD_AT[1] + 20, 6) * (1 - progress(frame, at + CARD_AT[1] + 34, 10))} />
        </div>
      ),
    },
    {
      label: (
        <>
          run <span style={{ fontFamily: fonts.mono, fontSize: 28 }}>inkloop done</span>
        </>
      ),
      body: <Terminal width={W - 60} size={26} at={at + CARD_AT[2]} steps={[{ cmd: "inkloop done itm_3f9c…", at: at + CARD_AT[2] + 8 }]} />,
    },
  ];
  return (
    <>
      {cards.map((c, i) => {
        const x = i * (W + GAP);
        const a = at + CARD_AT[i];
        return (
          <React.Fragment key={i}>
            <div
              style={{
                position: "absolute",
                left: x,
                top,
                width: W,
                height: H,
                boxSizing: "border-box",
                padding: "26px 30px",
                borderRadius: radius.card,
                background: colors.card,
                border: `2px solid ${colors.rule}`,
                boxShadow: "0 8px 24px rgba(60,45,20,0.08)",
                ...appear(frame, fps, a, { distance: 16 }),
              }}
            >
              <div style={{ fontFamily: fonts.mono, fontWeight: 700, fontSize: 30, color: colors.red, marginBottom: 6 }}>{i + 1}</div>
              <div style={{ fontFamily: fonts.serif, fontSize: 32, lineHeight: 1.25, color: colors.ink, marginBottom: 28, minHeight: 80 }}>{c.label}</div>
              {c.body}
            </div>
            <Connector from={[x + W / 2, top - 10]} to={[N_ANN.x + N_ANN.w + 128 + (i - 1) * 60, ST.y + ST.h + 6]} at={a + 26} duration={12} color={colors.pen} width={2.5} arrow />
          </React.Fragment>
        );
      })}
    </>
  );
};

const EdgeTimeline: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const axisY = 430;
  const xs = [180, 600, 1020, 1440];
  return (
    <>
      <div style={{ position: "absolute", left: 0, top: 196, fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.ink, ...appear(frame, fps, at, { distance: 10 }) }}>
        Later syncs, with the box still ticked
      </div>
      <DrawPath d={`M 40 ${axisY} L 1700 ${axisY}`} at={at + 4} duration={24} color={colors.inkSoft} width={2.5} />
      <DrawPath d={`M 1684 ${axisY - 10} L 1700 ${axisY} L 1684 ${axisY + 10}`} at={at + 26} duration={6} color={colors.inkSoft} width={2.5} />
      {xs.map((x, i) => {
        const a = at + 10 + i * 24;
        const first = i === 0;
        return (
          <React.Fragment key={i}>
            <div style={{ position: "absolute", left: x - 6, top: axisY - 6, width: 12, height: 12, borderRadius: 6, background: first ? colors.pen : colors.inkSoft, opacity: fadeIn(frame, a, 8) }} />
            {/* ticked Done box above the axis */}
            <div style={{ position: "absolute", left: x - 70, top: axisY - 112, width: 140, display: "flex", flexDirection: "column", alignItems: "center", gap: 8, ...appear(frame, fps, a, { distance: 10 }) }}>
              <span style={{ fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft }}>sync {i + 1}</span>
              <div style={{ position: "relative", width: 48, height: 48 }}>
                <TickedBox p={first ? progress(frame, a + 6, 10) : 1} />
              </div>
            </div>
            {/* outcome below */}
            <div style={{ position: "absolute", left: x - 150, top: axisY + 30, width: 300, display: "flex", justifyContent: "center", ...appear(frame, fps, a + 14, { distance: 10 }) }}>
              {first ? (
                <Chip tone="pen" solid size={28}>
                  review sent
                </Chip>
              ) : (
                <Chip tone="faint" size={28}>
                  stored, nothing sent
                </Chip>
              )}
            </div>
          </React.Fragment>
        );
      })}
      <HandNote x={1100} y={560} text={"edge, not level  "} size={60} at={at + 150} duration={36} color={colors.red} rotate={-3} />
      <div style={{ position: "absolute", left: 0, top: 580, width: 1000, fontFamily: fonts.serif, fontSize: 30, color: colors.inkSoft, ...appear(frame, fps, at + 112, { distance: 10 }) }}>
        Done fires on the change to ticked. A second review needs an explicit signal: the plugin button or <span style={{ fontFamily: fonts.mono, fontSize: 28 }}>inkloop done</span>.
      </div>
    </>
  );
};

const TickedBox: React.FC<{ p: number }> = ({ p }) => (
  <>
    <div style={{ position: "absolute", inset: 0, border: `3px solid ${colors.ink}`, borderRadius: 3 }} />
    <div style={{ position: "absolute", left: 2, top: 2 }}>
      <Mark kind="tick" size={44} p={p} />
    </div>
  </>
);

