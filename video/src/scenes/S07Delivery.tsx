/**
 * Chapter 07 · Getting it onto the tablet. Hub on the left, Manta on the
 * right, two lanes between: Dropbox (works today) and the plugin (built,
 * never run on a device).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, HandNote, InkPage1, Node, PenCircle, TabletPage, appear, fadeIn, progress, tabletOuterSize } from "../components";
import { colors, fonts, radius } from "../theme";
import { DeviceButton, DocIcon, LockIcon, M } from "./parts/ch04to09/helpers";
import { lines } from "../narration";

export const meta = { id: "S07", chapter: "07", title: "Getting it onto the tablet" };

export const C = buildCaptions(lines("S07"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// Layout (content box 1728 x 690)
const HUB = { x: 0, y: 190, w: 250, h: 190 };
const TAB_W = 290;
const TAB = tabletOuterSize(TAB_W);
const TAB_X = 1728 - TAB.width;
const TAB_Y = 56;
const BEZEL = Math.round(TAB_W * 0.05);
const SCREEN = { x: TAB_X + BEZEL, y: TAB_Y + BEZEL, w: TAB_W, h: (TAB_W * 4) / 3 };
const LANE_X = 400;
const FOLDER = { x: LANE_X, y: 52, w: 860 };
const PANEL = { x: LANE_X, y: 486, w: 860, h: 196 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  // line 1: "Dropbox works today: the hub adds a PDF to a folder your tablet syncs."
  const dropboxAt = c0 + 54;
  const pdfRowAt = c0 + 124;
  const syncAt = c0 + 166;
  // line 2: "Your pen strokes are saved in a sidecar file next to the PDF, which the hub reads and never modifies."
  const inkAt = c1 + 2;
  const markRowAt = c1 + 62;
  const readsAt = c1 + 126;
  // line 3: "The second is a Manta plugin with Fetch and Done buttons. It is built, but has never run on a real device."
  const pluginAt = c2 + 14;
  const buttonsAt = c2 + 54;
  const neverAt = c2 + 140;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="tablet" track={C}>
      {/* hub */}
      <Node x={HUB.x} y={HUB.y} w={HUB.w} h={HUB.h} label="inkloop-hub" mono size={28} subtitle="Cloudflare Worker" at={c0 + 2} />

      {/* tablet */}
      <div style={{ position: "absolute", left: TAB_X, top: TAB_Y, ...appear(frame, fps, c0 + 10, { distance: 18 }) }}>
        <TabletPage page={1} width={TAB_W} device>
          <InkPage1 at={inkAt} parts={["a1"]} width={16} />
          {/* a2's underline goes on during the a1 note, so all ink is down before the sidecar syncs back */}
          <InkPage1 at={inkAt - 50} parts={["a2"]} width={16} />
        </TabletPage>
      </div>
      {/* blank screen until the first sync */}
      <div style={{ position: "absolute", left: SCREEN.x, top: SCREEN.y, width: SCREEN.w, height: SCREEN.h, background: colors.screen, opacity: 1 - fadeIn(frame, syncAt + 14, 14) }} />
      <div style={{ position: "absolute", left: TAB_X, width: TAB.width, top: TAB_Y + TAB.height + 12, textAlign: "center", fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft, opacity: fadeIn(frame, c0 + 20, 12) }}>
        Supernote Manta
      </div>
      {/* plugin buttons on the screen (line 3) */}
      <div style={{ position: "absolute", left: SCREEN.x, width: SCREEN.w, top: SCREEN.y + SCREEN.h - 74, height: 74, boxSizing: "border-box", paddingTop: 12, background: colors.screen, borderTop: `2px solid ${colors.inkFaint}`, display: "flex", justifyContent: "center", gap: 14, ...appear(frame, fps, buttonsAt, { distance: 10 }) }}>
        <DeviceButton label="Fetch" size={26} pressed={progress(frame, buttonsAt + 16, 6) * (1 - progress(frame, buttonsAt + 26, 8))} />
        <DeviceButton label="Done" size={26} pressed={progress(frame, buttonsAt + 40, 6) * (1 - progress(frame, buttonsAt + 50, 8))} />
      </div>

      {/* ================= Lane 1: Dropbox ================= */}
      <LaneHeader x={LANE_X} y={0} title="Dropbox" note="works with what you have today" at={dropboxAt} badge={<Chip tone="pen" solid size={26}>the path today</Chip>} badgeAt={dropboxAt + 30} />
      <FolderCard at={dropboxAt + 16} pdfAt={pdfRowAt} markAt={markRowAt} />
      <Connector from={[HUB.x + HUB.w + 8, HUB.y + 30]} to={[FOLDER.x - 10, FOLDER.y + 70]} at={pdfRowAt - 16} duration={14} label="adds a PDF" labelOffset={[-40, -44]} />
      {/* sync both ways */}
      <Connector from={[FOLDER.x + FOLDER.w + 8, FOLDER.y + 100]} to={[TAB_X - 10, FOLDER.y + 100]} at={syncAt} duration={12} label="tap sync" labelOffset={[0, 30]} />
      <Connector from={[TAB_X - 10, FOLDER.y + 160]} to={[FOLDER.x + FOLDER.w + 8, FOLDER.y + 160]} at={markRowAt - 12} duration={12} color={colors.pen} />
      {/* hub notices the sidecar ("which the hub reads"), then the rules ("and never modifies") */}
      <Connector from={[FOLDER.x - 10, FOLDER.y + 150]} to={[HUB.x + HUB.w + 8, HUB.y + 90]} at={readsAt - 6} duration={14} color={colors.pen} />
      <Locks noticeAt={readsAt} at={readsAt + 30} />

      {/* ================= Lane 2: plugin ================= */}
      <LaneHeader x={LANE_X} y={PANEL.y - 50} title="Manta plugin" note="built and unit-tested" at={pluginAt} badge={<Chip tone="red" solid size={26}>never run on a real device</Chip>} badgeAt={neverAt} />
      <div style={{ position: "absolute", inset: 0, opacity: 1 - 0.45 * progress(frame, neverAt + 6, 16) }}>
        <PluginPanel at={pluginAt + 8} />
      </div>
      <Connector from={[HUB.x + HUB.w + 8, HUB.y + HUB.h - 30]} to={[PANEL.x - 10, PANEL.y + 60]} at={pluginAt + 18} duration={14} label="HTTPS" labelOffset={[-64, 0]} />
    </SceneFrame>
  );
};

const LaneHeader: React.FC<{ x: number; y: number; title: string; note: string; at: number; badge?: React.ReactNode; badgeAt?: number }> = ({ x, y, title, note, at, badge, badgeAt = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: x, top: y, display: "flex", alignItems: "baseline", gap: 16, ...appear(frame, fps, at, { distance: 10, from: "left" }) }}>
      <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.ink }}>{title}</span>
      <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.inkSoft }}>{note}</span>
      {badge && <span style={{ alignSelf: "center", ...appear(frame, fps, badgeAt, { distance: 8 }) }}>{badge}</span>}
    </div>
  );
};

const FolderCard: React.FC<{ at: number; pdfAt: number; markAt: number }> = ({ at, pdfAt, markAt }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const row = (a: number, name: string, color: string, icon: React.ReactNode) => (
    <div style={{ display: "flex", alignItems: "center", gap: 14, height: 52, ...appear(frame, fps, a, { distance: 10, from: "left" }) }}>
      {icon}
      <span style={{ fontFamily: fonts.mono, fontSize: 28, color }}>{name}</span>
    </div>
  );
  // "[ae0a8a]" position on the .mark row: icon 27 + gap 14 + 8 chars "<Title> " at 16.8 px
  const idX = 27 + 14 + 8 * 16.8;
  return (
    <div
      style={{
        position: "absolute",
        left: FOLDER.x,
        top: FOLDER.y,
        width: FOLDER.w,
        boxSizing: "border-box",
        padding: "14px 26px 16px",
        borderRadius: radius.card,
        background: colors.card,
        border: `2px solid ${colors.rule}`,
        boxShadow: "0 8px 24px rgba(60,45,20,0.08)",
        ...appear(frame, fps, at, { distance: 14 }),
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 12, fontFamily: fonts.mono, fontSize: 28, color: colors.inkSoft, marginBottom: 8 }}>
        <FolderIcon />
        /Supernote/Document/Inkloop/
      </div>
      {row(pdfAt, "<Title> [ae0a8a].pdf", colors.ink, <DocIcon size={34} />)}
      <div style={{ position: "relative" }}>
        {row(markAt, "<Title> [ae0a8a].pdf.mark", colors.pen, <DocIcon size={34} color={colors.pen} />)}
        {/* the doc id in the filename ties the sidecar to its Item (quiet detail, early on the row) */}
        <PenCircle x={idX} y={8} w={8 * 16.8} h={36} pad={6} at={markAt + 20} duration={14} width={3.5} color={colors.red} />
        <HandNote x={490} y={2} text={"doc id → its Item"} size={40} at={markAt + 34} duration={26} color={colors.red} rotate={-2} />
      </div>
    </div>
  );
};

const Locks: React.FC<{ at: number; noticeAt: number }> = ({ at, noticeAt }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rules: React.ReactNode[] = [
    <>paths limited in code to <M>/Supernote</M> and <M>/Inkloop</M></>,
    <>PDFs are added, never overwritten</>,
    <><M>.mark</M> files are never written, moved or deleted</>,
  ];
  return (
    <div style={{ position: "absolute", left: FOLDER.x + 26, top: FOLDER.y + 194, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, fontFamily: fonts.serif, fontSize: 28, color: colors.ink, ...appear(frame, fps, noticeAt, { distance: 10, from: "left" }) }}>
        <EyeIcon />
        <span>
          the hub notices it: a Dropbox webhook, plus a poll every 5 min
        </span>
      </div>
      {rules.map((r, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 14, fontFamily: fonts.serif, fontSize: 28, color: colors.ink, ...appear(frame, fps, at + i * 12, { distance: 10, from: "left" }) }}>
          <LockIcon size={26} color={colors.red} />
          <span>{r}</span>
        </div>
      ))}
    </div>
  );
};

const PluginPanel: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const row = (a: number, btn: string, lines: React.ReactNode[]) => (
    <div style={{ display: "flex", alignItems: "center", gap: 24, ...appear(frame, fps, a, { distance: 10, from: "left" }) }}>
      <div style={{ width: 130 }}>
        <DeviceButton label={btn} size={28} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, fontFamily: fonts.mono, fontSize: 26, lineHeight: 1.35, color: colors.ink }}>
        {lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  );
  return (
    <div
      style={{
        position: "absolute",
        left: PANEL.x,
        top: PANEL.y,
        width: PANEL.w,
        height: PANEL.h,
        boxSizing: "border-box",
        padding: "18px 26px",
        borderRadius: radius.card,
        background: colors.card,
        border: `2px dashed ${colors.inkFaint}`,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        gap: 18,
        ...appear(frame, fps, at, { distance: 14 }),
      }}
    >
      {row(at + 14, "Fetch", [
        <>GET /v1/device/pending <span style={{ color: colors.inkSoft }}>→ save PDFs</span></>,
        <>POST /v1/device/ack</>,
      ])}
      {row(at + 36, "Done", [
        <span style={{ fontFamily: fonts.serif, fontSize: 28, color: colors.inkSoft }}>upload the open document's .mark to</span>,
        <>POST /v1/device/ink?done=true</>,
      ])}
    </div>
  );
};

const EyeIcon: React.FC = () => (
  <svg width={26} height={26} viewBox="0 0 24 24" style={{ flex: "none" }}>
    <path d="M 2 12 Q 12 3 22 12 Q 12 21 2 12 Z" fill="none" stroke={colors.pen} strokeWidth={2.2} strokeLinejoin="round" />
    <circle cx={12} cy={12} r={3.2} fill={colors.pen} />
  </svg>
);

const FolderIcon: React.FC = () => (
  <svg width={34} height={28} viewBox="0 0 34 28" style={{ flex: "none" }}>
    <path d="M 2 5 Q 2 2 5 2 H 13 L 16 6 H 29 Q 32 6 32 9 V 23 Q 32 26 29 26 H 5 Q 2 26 2 23 Z" fill="none" stroke={colors.inkSoft} strokeWidth={2.4} strokeLinejoin="round" />
  </svg>
);
