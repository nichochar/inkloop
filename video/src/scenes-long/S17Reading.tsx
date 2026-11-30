/**
 * Chapter 17 · Using it: reading. Three ways in (email, Dropbox inbox, URL)
 * -> the tablet with the running example's ink -> a Notion page in the
 * AI inbox, laid out like notes.md (packages/interpret/test/__snapshots__/notes.md).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, DoneTick, InkPage1, TabletPage, appear, tabletOuterSize } from "../components";
import { colors, fonts, radius, type } from "../theme";
import { RUNNING } from "../pageGeometry";
import { DocGlyph, Line } from "./parts/ch16to21/ui";

export const meta = { id: "S17", chapter: "17", title: "Using it: reading" };

export const C = buildCaptions([
  { text: "For reading, forward an email, drop a file in a Dropbox folder, or send a URL.", hold: 2.6 },
  { text: "Highlight and scribble, tick Done, and your notes are filed as a page in your Notion AI inbox, with the annotated PDF.", hold: 3.6 },
]);
export const durationInFrames = C.durationInFrames;

// layout (content-box px)
const CARD_W = 566;
const CARD_H = 150;
const CARD_YS = [40, 285, 530];
const TAB_W = 372;
const TAB = tabletOuterSize(TAB_W);
const TAB_X = 664;
const TAB_Y = 34;
const NOTION = { x: 1150, y: 10, w: 578, h: 640 };

const ENTRIES = [
  { title: "Forward an email", detail: "in@inkloop.nicholascharriere.com" },
  { title: "Drop a file in Dropbox", detail: "/Inkloop/inbox/" },
  { title: "Send a URL", detail: "inkloop send https://…" },
];

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1] = [0, 1].map(C.cue);

  const entryAt = [c0 + 16, c0 + 74, c0 + 132];
  const tabletAt = c0 + 6;
  const inkAt = c1 + 12;
  const doneAt = c1 + 150;
  const notionAt = c1 + 186;
  const row = (i: number) => notionAt + 22 + i * 16;

  const tabMidY = TAB_Y + TAB.height / 2;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ---------- three ways in ---------- */}
      {ENTRIES.map((e, i) => (
        <React.Fragment key={e.title}>
          <div
            style={{
              position: "absolute",
              left: 0,
              top: CARD_YS[i],
              width: CARD_W,
              height: CARD_H,
              boxSizing: "border-box",
              padding: "24px 28px",
              borderRadius: radius.card,
              background: colors.card,
              border: `2px solid ${colors.rule}`,
              boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 10px 26px rgba(60,45,20,0.08)",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 12,
              ...appear(frame, fps, entryAt[i], { distance: 16, from: "left" }),
            }}
          >
            <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, lineHeight: 1.1, color: colors.ink }}>{e.title}</div>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.pen, whiteSpace: "nowrap" }}>{e.detail}</div>
          </div>
          <Connector
            from={[CARD_W + 10, CARD_YS[i] + CARD_H / 2]}
            to={[TAB_X - 14, tabMidY + (i - 1) * 60]}
            at={entryAt[i] + 14}
            duration={16}
            color={colors.ink}
          />
        </React.Fragment>
      ))}

      {/* ---------- tablet ---------- */}
      <div style={{ position: "absolute", left: TAB_X, top: TAB_Y, ...appear(frame, fps, tabletAt, { distance: 18 }) }}>
        <TabletPage page={1} width={TAB_W} device>
          <InkPage1 at={inkAt} />
          <DoneTick at={doneAt} />
        </TabletPage>
      </div>
      <div
        style={{
          position: "absolute",
          left: TAB_X,
          width: TAB.width,
          top: TAB_Y + TAB.height + 26,
          display: "flex",
          justifyContent: "center",
          ...appear(frame, fps, c0 + 180, { distance: 10 }),
        }}
      >
        <Chip tone="pen">profile: read</Chip>
      </div>

      {/* tablet -> Notion */}
      <Connector from={[TAB_X + TAB.width + 12, tabMidY]} to={[NOTION.x - 14, tabMidY]} at={doneAt + 16} duration={16} color={colors.pen} label="Done" />

      {/* ---------- Notion page (paper drawing, not the real UI) ---------- */}
      <div
        style={{
          position: "absolute",
          left: NOTION.x,
          top: NOTION.y,
          width: NOTION.w,
          height: NOTION.h,
          boxSizing: "border-box",
          borderRadius: radius.card,
          background: colors.card,
          border: `2px solid ${colors.rule}`,
          boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 14px 34px rgba(60,45,20,0.10)",
          padding: "20px 34px",
          ...appear(frame, fps, notionAt, { distance: 18 }),
        }}
      >
        <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint, paddingBottom: 12, borderBottom: `1.5px solid ${colors.rule}` }}>
          Notion · AI inbox
        </div>
        <Line at={row(0)} style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, lineHeight: 1.18, color: colors.ink, marginTop: 22 }}>
          Debounce and idempotency for the .mark watcher
        </Line>
        <Line at={row(1)} style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small, color: colors.inkSoft, marginTop: 12 }}>
          Highlights and notes from 29 November 2026.
        </Line>
        <Line at={row(2)} style={{ marginTop: 20 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 14,
              padding: "8px 18px 8px 12px",
              borderRadius: 10,
              border: `2px solid ${colors.rule}`,
              background: colors.paper,
            }}
          >
            <DocGlyph size={24} />
            <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.ink }}>annotated.pdf</span>
          </span>
        </Line>
        <Line at={row(3)} style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 32, color: colors.ink, marginTop: 30 }}>
          Page 1
        </Line>
        <Quote at={row(4)} text="three duplicate reviews" />
        <Quote at={row(5)} text="(default 90 s)" />
        <Line at={row(6)} style={{ fontFamily: fonts.serif, fontSize: 32, color: colors.ink, marginTop: 12 }}>
          {RUNNING.a1Note}
        </Line>
      </div>
    </SceneFrame>
  );
};

const Quote: React.FC<{ at: number; text: string }> = ({ at, text }) => (
  <Line at={at} style={{ marginTop: 16, borderLeft: `5px solid ${colors.ink}`, paddingLeft: 20, fontFamily: fonts.serif, fontSize: 32, lineHeight: 1.3, color: colors.ink }}>
    {text}
  </Line>
);
