/**
 * Chapter 08 · Done is explicit. Old guess (page turn) vs. an explicit tick;
 * then the state diagram annotating -> done -> reviewed with ink that is only
 * stored; the three ways to say Done; and the edge-not-level rule after a
 * review exists.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, DoneTick, DrawPath, HandNote, Node, PenArrow, TabletPage, Terminal, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius } from "../theme";
import { DeviceButton, DocIcon, Mark, Phase } from "./parts/ch04to09/helpers";

export const meta = { id: "S08", chapter: "08", title: "Done is explicit" };

export const C = buildCaptions([
  { text: "The old prototype guessed you were finished when you turned a page. Now Done is explicit." },
  { text: "Ink without Done is stored and the item sits at annotating. Nothing is interpreted, nothing is sent." },
  { text: "Three ways to say Done: tick the box on any page, press the plugin button, or run inkloop done.", hold: 0.5 },
  { text: "After a review exists, later ink is stored but starts nothing. A ticked box stays ticked, so it must not re-send on every sync.", hold: 0.5 },
]);
export const durationInFrames = C.durationInFrames;

// state diagram (top band)
const ST = { y: 20, h: 96 };
const N_ANN = { x: 120, w: 330 };
const N_DONE = { x: 700, w: 250 };
const N_REV = { x: 1200, w: 330 };
const FOOTER_VIEW = { x: 1150, y: 2385, w: 700, h: 170 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);
  const doneEdgeAt = c2 + 20;
  const revActive = frame >= c3 + 4;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="done" track={C}>
      {/* ============ caption 1: old guess vs explicit ============ */}
      <Phase from={0} to={c1 - 4}>
        <OldPrototype at={c0 + 6} />
        <div style={{ position: "absolute", left: 880, top: 70, ...appear(frame, fps, c0 + 100, { distance: 14 }) }}>
          <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 42, color: colors.pen, marginBottom: 18 }}>Now: you say when</div>
          <TabletPage page={3} width={848} height={Math.round((848 * FOOTER_VIEW.h) / FOOTER_VIEW.w)} view={FOOTER_VIEW}>
            <DoneTick at={c0 + 140} width={14} />
          </TabletPage>
          <div style={{ marginTop: 18, fontFamily: fonts.serif, fontSize: 30, color: colors.inkSoft, opacity: fadeIn(frame, c0 + 160, 12) }}>
            the footer of every page has a Done box
          </div>
        </div>
      </Phase>

      {/* ============ state diagram (captions 2-4) ============ */}
      <Phase from={c1}>
        <Node x={N_ANN.x} y={ST.y} w={N_ANN.w} h={ST.h} label="annotating" mono size={34} at={c1 + 4} active={frame < doneEdgeAt} />
        <Node x={N_DONE.x} y={ST.y} w={N_DONE.w} h={ST.h} label="done" mono size={34} at={c1 + 12} active={frame >= doneEdgeAt && !revActive} />
        <Node x={N_REV.x} y={ST.y} w={N_REV.w} h={ST.h} label="reviewed" mono size={34} at={c1 + 20} active={revActive} />
        <Connector from={[N_ANN.x + N_ANN.w + 10, ST.y + ST.h / 2]} to={[N_DONE.x - 10, ST.y + ST.h / 2]} at={c1 + 14} duration={14} color={colors.pen} width={3.5} label={<span style={{ color: colors.pen, fontWeight: 700 }}>Done</span>} labelOffset={[0, -30]} />
        <Connector from={[N_DONE.x + N_DONE.w + 10, ST.y + ST.h / 2]} to={[N_REV.x - 10, ST.y + ST.h / 2]} at={c1 + 22} duration={14} label="interpret" labelOffset={[0, -30]} />
        <div style={{ position: "absolute", left: 0, right: 0, top: ST.y + ST.h + 40, height: 2, background: colors.rule, opacity: fadeIn(frame, c1 + 20, 12) }} />
      </Phase>

      {/* caption 2: ink without Done */}
      <Phase from={c1} to={c2 - 4}>
        <InkWithoutDone at={c1 + 30} />
      </Phase>

      {/* caption 3: three triggers */}
      <Phase from={c2} to={c3 - 4}>
        <Triggers at={c2 + 4} />
      </Phase>

      {/* caption 4: edge, not level */}
      <Phase from={c3}>
        <EdgeTimeline at={c3 + 10} />
      </Phase>
    </SceneFrame>
  );
};

/* ------------------------------------------------------------------ */

const OldPrototype: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const W = 210;
  return (
    <div style={{ position: "absolute", left: 0, top: 40, width: 780, height: 560, boxSizing: "border-box", borderRadius: radius.card, border: `2px dashed ${colors.inkFaint}`, ...appear(frame, fps, at, { distance: 14 }) }}>
      <div style={{ position: "absolute", left: 32, top: 24, fontFamily: fonts.serif, fontWeight: 700, fontSize: 40, color: colors.inkSoft }}>The old prototype</div>
      <div style={{ position: "absolute", left: 60, top: 140, opacity: 0.85 }}>
        <TabletPage page={1} width={W} />
      </div>
      <div style={{ position: "absolute", left: 420, top: 140, opacity: fadeIn(frame, at + 40, 10) * 0.85 }}>
        <TabletPage page={2} width={W} />
      </div>
      <PenArrow from={[60 + W - 10, 150]} to={[420 + 20, 150]} bend={-0.3} at={at + 24} duration={20} width={4} color={colors.inkSoft} />
      <div style={{ position: "absolute", left: 265, top: 84, width: 180, textAlign: "center", fontFamily: fonts.hand, fontWeight: 700, fontSize: 36, color: colors.inkSoft, opacity: fadeIn(frame, at + 30, 10) }}>page turn</div>
      <div style={{ position: "absolute", left: 60, top: 446, display: "flex", alignItems: "center", gap: 16, ...appear(frame, fps, at + 56, { distance: 10 }) }}>
        <span style={{ fontFamily: fonts.serif, fontSize: 32, color: colors.ink }}>
          ⇒ “you must be finished”
        </span>
        <Mark kind="cross" size={40} p={progress(frame, at + 80, 10)} />
      </div>
      <div style={{ position: "absolute", left: 60, top: 500, fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.red, opacity: fadeIn(frame, at + 90, 12) }}>
        a guess, not a signal from you
      </div>
    </div>
  );
};

const InkWithoutDone: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const top = 200;
  return (
    <>
      <div style={{ position: "absolute", left: 0, top, fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.ink, ...appear(frame, fps, at, { distance: 10 }) }}>Ink arrives, no Done yet</div>
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ position: "absolute", left: 0, top: top + 70 + i * 74, display: "flex", alignItems: "center", gap: 18, ...appear(frame, fps, at + 20 + i * 24, { distance: 12, from: "left" }) }}>
          <DocIcon size={40} color={colors.pen} />
          <span style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.inkSoft, width: 160 }}>sync {i + 1}</span>
          <Mark kind="tick" size={32} p={progress(frame, at + 34 + i * 24, 10)} />
          <span style={{ fontFamily: fonts.serif, fontSize: 32, color: colors.ink }}>ink stored</span>
          <span style={{ marginLeft: 12 }}>
            <Chip tone="pen">annotating</Chip>
          </span>
        </div>
      ))}
      {/* arrow up to the annotating node */}
      <Connector from={[N_ANN.x + N_ANN.w / 2 + 300, top + 70]} to={[N_ANN.x + N_ANN.w / 2 + 40, ST.y + ST.h + 8]} at={at + 90} duration={14} color={colors.pen} width={2.5} bend={0.15} />
      {/* right: what does not happen */}
      <div style={{ position: "absolute", left: 980, top, width: 748 }}>
        <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.inkSoft, ...appear(frame, fps, at + 60, { distance: 10 }) }}>Meanwhile</div>
        {["interpret: not started", "sinks: nothing sent"].map((t, i) => (
          <div key={t} style={{ marginTop: i === 0 ? 30 : 22, display: "flex", alignItems: "center", gap: 18, ...appear(frame, fps, at + 76 + i * 20, { distance: 10, from: "left" }) }}>
            <Mark kind="cross" size={34} p={progress(frame, at + 88 + i * 20, 10)} />
            <span style={{ fontFamily: fonts.mono, fontSize: 30, color: colors.inkSoft }}>{t}</span>
          </div>
        ))}
        <HandNote x={0} y={200} text={"waits for Done, for hours or days  "} size={44} at={at + 120} color={colors.red} rotate={-2} />
      </div>
    </>
  );
};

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
          <DoneTick at={at + 40} width={14} />
        </TabletPage>
      ),
    },
    {
      label: <>press the plugin's Done button</>,
      body: (
        <div style={{ display: "flex", justifyContent: "center", paddingTop: 30 }}>
          <DeviceButton label="Done" size={44} pressed={progress(frame, at + 70, 6) * (1 - progress(frame, at + 84, 10))} />
        </div>
      ),
    },
    {
      label: (
        <>
          run <span style={{ fontFamily: fonts.mono, fontSize: 28 }}>inkloop done</span>
        </>
      ),
      body: <Terminal width={W - 60} size={26} at={at + 80} steps={[{ cmd: "inkloop done itm_3f9c…", at: at + 96 }]} />,
    },
  ];
  return (
    <>
      {cards.map((c, i) => {
        const x = i * (W + GAP);
        const a = at + i * 30;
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
            <Connector from={[x + W / 2, top - 10]} to={[N_ANN.x + N_ANN.w + 128 + (i - 1) * 60, ST.y + ST.h + 6]} at={a + 50} duration={14} color={colors.pen} width={2.5} arrow />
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
      <DrawPath d={`M 40 ${axisY} L 1700 ${axisY}`} at={at + 10} duration={30} color={colors.inkSoft} width={2.5} />
      <DrawPath d={`M 1684 ${axisY - 10} L 1700 ${axisY} L 1684 ${axisY + 10}`} at={at + 38} duration={6} color={colors.inkSoft} width={2.5} />
      {xs.map((x, i) => {
        const a = at + 30 + i * 34;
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
      <HandNote x={1100} y={560} text={"edge, not level  "} size={60} at={at + 190} color={colors.red} rotate={-3} />
      <div style={{ position: "absolute", left: 0, top: 580, width: 1000, fontFamily: fonts.serif, fontSize: 30, color: colors.inkSoft, ...appear(frame, fps, at + 176, { distance: 10 }) }}>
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

