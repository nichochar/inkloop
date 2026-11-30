/**
 * Chapter 02 · Two profiles. An Item node splits into the review and read
 * profile cards; each card fills in row by row with its caption.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, Node, PenUnderline, appear, fadeIn } from "../components";
import { colors, fonts, radius, type } from "../theme";

export const meta = { id: "S02", chapter: "02", title: "Two profiles" };

export const C = buildCaptions([
  { text: "Every document is an Item with one of two profiles.", hold: 0.6 },
  { text: "review: an agent wrote it. The output is a structured review that maps your marks to source lines.", hold: 1.2 },
  { text: "read: you loaded it. The output is an annotated PDF plus your highlights and notes, filed in Notion.", hold: 1.5 },
]);
export const durationInFrames = C.durationInFrames;

const CARD_W = 790;
const CARD_Y = 200;
const CARD_H = 450;
const LEFT_X = 0;
const RIGHT_X = 1728 - CARD_W;

type Row = { label: string; value: React.ReactNode };

export const Scene: React.FC = () => {
  const c0 = C.cue(0);
  const c1 = C.cue(1);
  const c2 = C.cue(2);

  const reviewRows: Row[] = [
    { label: "examples", value: <Chips items={["plan", "PR explainer", "questionnaire"]} /> },
    {
      label: "output",
      value: (
        <span>
          <Mono>review.json</Mono> + <Mono>summary.md</Mono>
          <br />
          <Soft>for the agent</Soft>
        </span>
      ),
    },
    { label: "maps", value: <span>your marks → <Mono>source lines</Mono></span> },
    { label: "default route", value: <span>pull only</span> },
  ];
  const readRows: Row[] = [
    { label: "examples", value: <Chips items={["article", "email", "PDF"]} /> },
    {
      label: "output",
      value: (
        <span>
          <Mono>annotated.pdf</Mono> + <Mono>notes.md</Mono>
          <br />
          <Soft>highlights and notes</Soft>
        </span>
      ),
    },
    {
      label: "default route",
      value: (
        <span>
          Notion page under “AI inbox”
          <br />
          <Soft>Dropbox folder as fallback</Soft>
        </span>
      ),
    },
  ];

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      <Node
        x={(1728 - 440) / 2}
        y={0}
        w={440}
        h={116}
        label="Item"
        subtitle={<span style={{ fontFamily: fonts.mono, whiteSpace: "nowrap" }}>profile: review | read</span>}
        at={c0 + 4}
        size={46}
      />
      <Connector from={[864 - 230, 58]} to={[LEFT_X + CARD_W / 2, CARD_Y - 16]} bend={0.18} at={c0 + 30} duration={20} />
      <Connector from={[864 + 230, 58]} to={[RIGHT_X + CARD_W / 2, CARD_Y - 16]} bend={-0.18} at={c0 + 30} duration={20} />

      <ProfileCard x={LEFT_X} name="review" who="an agent wrote it" headAt={c0 + 46} rowsAt={c1 + 10} until={c2} rows={reviewRows} />
      <ProfileCard x={RIGHT_X} name="read" who="you loaded it" headAt={c0 + 56} rowsAt={c2 + 10} rows={readRows} />
    </SceneFrame>
  );
};

const ProfileCard: React.FC<{ x: number; name: string; who: string; headAt: number; rowsAt: number; until?: number; rows: Row[] }> = ({
  x,
  name,
  who,
  headAt,
  rowsAt,
  until,
  rows,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const active = fadeIn(frame, rowsAt - 10, 14) * (until === undefined ? 1 : 1 - fadeIn(frame, until, 14));
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: CARD_Y,
        width: CARD_W,
        height: CARD_H,
        boxSizing: "border-box",
        padding: "34px 40px",
        borderRadius: radius.card,
        background: colors.card,
        border: `2.5px solid ${active > 0.5 ? colors.pen : colors.rule}`,
        boxShadow: `0 0 0 ${6 * active}px ${colors.penSoft}, 0 12px 32px rgba(60,45,20,0.08)`,
        ...appear(frame, fps, headAt, { distance: 18 }),
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 22, marginBottom: 30, position: "relative" }}>
        <span style={{ fontFamily: fonts.mono, fontWeight: 700, fontSize: 52, color: colors.pen, lineHeight: 1 }}>{name}</span>
        <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.body, color: colors.inkSoft }}>“{who}”</span>
        <PenUnderline x1={0} x2={name.length * 31.5} y={66} at={rowsAt - 6} duration={12} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
        {rows.map((r, i) => (
          <div key={r.label} style={{ display: "flex", alignItems: "baseline", gap: 24, ...appear(frame, fps, rowsAt + 14 + i * 18, { distance: 14, from: "left" }) }}>
            <div style={{ width: 216, flex: "none", whiteSpace: "nowrap", fontFamily: fonts.mono, fontSize: type.small, color: colors.inkFaint }}>{r.label}</div>
            <div style={{ fontFamily: fonts.serif, fontSize: 33, lineHeight: 1.3, color: colors.ink }}>{r.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

const Chips: React.FC<{ items: string[] }> = ({ items }) => (
  <span style={{ display: "inline-flex", gap: 8, flexWrap: "nowrap", verticalAlign: "middle" }}>
    {items.map((i) => (
      <Chip key={i} mono={false} size={26}>
        {i}
      </Chip>
    ))}
  </span>
);

const Mono: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ fontFamily: fonts.mono, fontSize: "0.86em", color: colors.ink }}>{children}</span>
);
const Soft: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ color: colors.inkSoft, fontSize: "0.85em" }}>{children}</span>
);
