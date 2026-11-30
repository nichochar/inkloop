/**
 * Chapter 11 · What comes back. The review bundle fans out as files, then
 * summary.md is shown in its real format with the running example; the a1
 * entry is traced back to lines 13-17 of the markdown. Read items get
 * notes.md and the annotated PDF instead.
 *
 * Format: packages/interpret/test/__snapshots__/summary.md and notes.md;
 * source lines: packages/render/test/fixtures/review-plan.md.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, DoneTick, DrawPath, InkPage1, InkPage2, PenCircle, TabletPage, appear, fadeIn, progress } from "../components";
import { colors, fonts, type } from "../theme";
import { At, DocIcon, FolderIcon, Mono, Serif, vis } from "./parts/ch10to15/common";
import { lines } from "../narration";

export const meta = { id: "S11", chapter: "11", title: "What comes back" };

export const C = buildCaptions(lines("S11"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// ---- layout (content box 1728 x 690) ----
const CARD = { x: 540, y: 0, w: 1188, h: 690 };
const MONO = 26;
const LH = 37;
const HALF = 16;
const BODY_TOP = 70; // first text line, relative to the card

type L = { t: string; k?: "h1" | "h2" | "q" | "b" | "dim" | "note" };

const SUMMARY: L[] = [
  { t: "# Handwritten review: Debounce and idempotency for the .mark watcher", k: "h1" },
  { t: "", k: "b" },
  { t: "Doc ae0a8a, revision 1, 3 pages. 2 annotations, 8 form fields.", k: "dim" },
  { t: "", k: "b" },
  { t: "1. a1 (p1, L13-L17): circled, intent: question" },
  { t: '   Marked: "(default 90 s)"' },
  { t: '   Note: "too long? try 30s"', k: "note" },
  { t: "   Crop: a1.png" },
  { t: "2. a2 (p1, L7): underlined, intent: emphasize" },
  { t: '   Marked: "three duplicate reviews"' },
  { t: "", k: "b" },
  { t: "Form answers", k: "h2" },
  { t: "- [x] Hash-based idempotency on (doc_id, mark_sha256, request_path) (p2)" },
  { t: "- Which debounce window should we ship, and why? (p3):" },
  { t: '  "60 s, covers two syncs"', k: "note" },
];

const NOTES: L[] = [
  { t: "# Debounce and idempotency for the .mark watcher", k: "h1" },
  { t: "", k: "b" },
  { t: "Highlights and notes from 29 November 2026.", k: "dim" },
  { t: "", k: "b" },
  { t: "## Page 1", k: "h2" },
  { t: "", k: "b" },
  { t: "> three duplicate reviews", k: "q" },
  { t: "", k: "b" },
  { t: "> (default 90 s)", k: "q" },
  { t: "", k: "b" },
  { t: "too long? try 30s", k: "note" },
  { t: "", k: "b" },
  { t: "## Answers", k: "h2" },
  { t: "", k: "b" },
  { t: "- [x] Hash-based idempotency on (doc_id, mark_sha256, request_path)" },
  { t: "- **Which debounce window should we ship, and why?**" },
  { t: "  60 s, covers two syncs", k: "note" },
];

/** y of line i (relative to card top). */
const lineY = (lines: L[], i: number) => {
  let y = BODY_TOP;
  for (let j = 0; j < i; j++) y += lines[j].k === "b" ? HALF : LH;
  return y;
};

const FILES = [
  { name: "summary.md", desc: "paste into an agent" },
  { name: "review.json", desc: "schema inkloop.review.v2" },
  { name: "annotated.pdf", desc: "your ink on the pages" },
  { name: "crops/*.png", desc: "your handwriting" },
  { name: "notes.md", desc: "read profile" },
];

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1] = [0, 1].map(C.cue);

  // line 0: "What comes back is a review bundle. The summary is written to paste
  // straight into an agent: what you marked, where, and what your note says."
  const filesAt = c0 + 4;
  const cardAt = c0 + 76;
  const a1At = c0 + 180; // "what you marked"
  const srcAt = c0 + 200; // "where"
  const linkAt = c0 + 218;
  const cropAt = c0 + 246; // "what your note says"
  // line 1: "For read items you get your highlights and notes in page order, plus the annotated PDF."
  const notesAt = c1 + 4;
  const pdfAt = c1 + 145;

  const filesO = vis(frame, filesAt, srcAt - 6, 10, 14);
  const srcO = vis(frame, srcAt, notesAt, 14, 14);
  const pdfO = fadeIn(frame, pdfAt, 16);
  const notesBundleO = vis(frame, notesAt + 4, pdfAt - 12, 10, 12);
  const summaryO = 1 - progress(frame, notesAt, 14);
  const notesO = fadeIn(frame, notesAt + 8, 16);

  // a1 row geometry for the link
  const a1Y = CARD.y + lineY(SUMMARY, 4) + LH / 2;
  const lTokX = CARD.x + 28 + 11 * MONO * 0.6;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="interpret" track={C}>
      {/* ============ left column, line 0: the bundle ============ */}
      {filesO > 0 && (
        <div style={{ position: "absolute", left: 0, top: 0, width: 500, opacity: filesO }}>
          <Bundle at={filesAt} highlightAt={cardAt - 10} />
        </div>
      )}

      {/* ============ left column, line 1: the bundle again, notes.md lit ============ */}
      {notesBundleO > 0 && (
        <div style={{ position: "absolute", left: 0, top: 0, width: 500, opacity: notesBundleO }}>
          <Bundle at={notesAt + 4} highlightAt={notesAt + 30} lit={4} />
        </div>
      )}

      {/* ============ left column, line 0 ("where"): the source ============ */}
      {srcO > 0 && <Source at={srcAt} opacity={srcO} />}

      {/* ============ left column, line 1: the annotated PDF ============ */}
      {pdfO > 0 && (
        <div style={{ position: "absolute", left: 60, top: 0, opacity: pdfO }}>
          <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft, marginBottom: 12 }}>annotated.pdf</div>
          <TabletPage page={1} width={380}>
            <InkPage1 at={-1000} />
            <DoneTick at={-1000} />
          </TabletPage>
          <div style={{ position: "absolute", left: 250, top: 330, width: 180, transform: "rotate(-4deg)" }}>
            <TabletPage page={2} width={180}>
              <InkPage2 at={-1000} />
            </TabletPage>
          </div>
        </div>
      )}

      {/* ============ the card: summary.md, then notes.md ============ */}
      <At x={CARD.x} y={CARD.y} w={CARD.w} h={CARD.h} at={cardAt}>
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            borderRadius: 14,
            background: colors.card,
            border: `2px solid ${colors.rule}`,
            boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
            overflow: "hidden",
          }}
        >
          <div style={{ height: 54, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 26px", background: colors.paperDeep, borderBottom: `2px solid ${colors.rule}` }}>
            <div style={{ position: "relative", height: 30, width: 300 }}>
              <span style={{ position: "absolute", fontFamily: fonts.mono, fontSize: type.small, fontWeight: 600, opacity: summaryO }}>summary.md</span>
              <span style={{ position: "absolute", fontFamily: fonts.mono, fontSize: type.small, fontWeight: 600, opacity: notesO }}>notes.md</span>
            </div>
            <div style={{ position: "relative", height: 30, width: 760, textAlign: "right", whiteSpace: "nowrap" }}>
              <span style={{ position: "absolute", right: 0, fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small, color: colors.pen, opacity: summaryO * fadeIn(frame, cardAt + 24) }}>
                written to be pasted into an agent
              </span>
              <span style={{ position: "absolute", right: 0, fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small, color: colors.pen, opacity: notesO }}>
                read profile: highlights and notes, page by page
              </span>
            </div>
          </div>
          {/* a1 highlight band */}
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: lineY(SUMMARY, 4) - 2,
              height: LH * 4 + 4,
              background: `rgba(31,79,193,${0.09 * progress(frame, a1At, 14)})`,
              boxShadow: `inset 5px 0 0 rgba(31,79,193,${progress(frame, a1At, 14)})`,
              opacity: summaryO,
            }}
          />
          <MdLines lines={SUMMARY} at={cardAt + 8} stagger={3} opacity={summaryO} />
          <MdLines lines={NOTES} at={notesAt + 8} stagger={4} opacity={notesO} />

          {/* crop thumbnail beside a1 */}
          <div style={{ position: "absolute", left: CARD.w - 300, top: lineY(SUMMARY, 4) - 4, opacity: fadeIn(frame, cropAt, 14) * summaryO }}>
            <TabletPage page={1} width={236} height={170} view={{ x: 1462, y: 1990, w: 458, h: 330 }} style={{ borderRadius: 6 }}>
              <InkPage1 at={-1000} parts={["a1"]} />
            </TabletPage>
            <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft, marginTop: 6 }}>crops/a1.png</div>
          </div>
        </div>
      </At>

      {/* L13-L17 underline + link to the source panel */}
      {summaryO > 0 && (
        <div style={{ position: "absolute", inset: 0, opacity: summaryO }}>
          <DrawPath d={`M ${lTokX} ${a1Y + 16} L ${lTokX + 7 * MONO * 0.6} ${a1Y + 16}`} at={linkAt - 16} duration={10} color={colors.pen} width={3} />
          <DrawPath
            d={`M ${CARD.x - 6} ${a1Y + LH} C ${CARD.x - 30} ${a1Y + LH}, ${SRC_HL.x + SRC_HL.w + 30} ${SRC_HL.y + SRC_HL.h / 2}, ${SRC_HL.x + SRC_HL.w + 8} ${SRC_HL.y + SRC_HL.h / 2}`}
            at={linkAt}
            duration={22}
            color={colors.pen}
            width={3}
          />
          <DrawPath
            d={`M ${SRC_HL.x + SRC_HL.w + 24} ${SRC_HL.y + SRC_HL.h / 2 - 12} L ${SRC_HL.x + SRC_HL.w + 8} ${SRC_HL.y + SRC_HL.h / 2} L ${SRC_HL.x + SRC_HL.w + 24} ${SRC_HL.y + SRC_HL.h / 2 + 12}`}
            at={linkAt + 20}
            duration={6}
            color={colors.pen}
            width={3}
          />
        </div>
      )}
    </SceneFrame>
  );
};

/** Markdown lines rendered as monospace text with light emphasis. */
const MdLines: React.FC<{ lines: L[]; at: number; stagger: number; opacity: number }> = ({ lines, at, stagger, opacity }) => {
  const frame = useCurrentFrame();
  if (opacity <= 0) return null;
  return (
    <div style={{ position: "absolute", left: 28, top: 0, right: 28, opacity }}>
      {lines.map((l, i) => {
        if (l.k === "b") return null;
        const color = l.k === "dim" ? colors.inkSoft : l.k === "q" ? colors.ink : l.k === "note" ? colors.pen : colors.ink;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              top: lineY(lines, i),
              height: LH,
              display: "flex",
              alignItems: "center",
              fontFamily: fonts.mono,
              fontSize: MONO,
              fontWeight: l.k === "h1" || l.k === "h2" ? 700 : 400,
              color,
              whiteSpace: "pre",
              opacity: fadeIn(frame, at + i * stagger, 8),
            }}
          >
            {l.t}
          </div>
        );
      })}
    </div>
  );
};

/** Caption 0: the bundle as a folder of files. */
const Bundle: React.FC<{ at: number; highlightAt: number; lit?: number }> = ({ at, highlightAt, lit: litIndex = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const hl = progress(frame, highlightAt, 12);
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 16, ...appear(frame, fps, at, { distance: 10 }) }}>
        <FolderIcon w={52} />
        <Serif size={type.h3} weight={700}>
          review bundle
        </Serif>
      </div>
      <div style={{ marginTop: 22, display: "flex", flexDirection: "column", gap: 12 }}>
        {FILES.map((f, i) => {
          const lit = i === litIndex ? hl : 0;
          return (
            <div
              key={f.name}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 18,
                padding: "10px 16px",
                borderRadius: 12,
                border: `2px solid ${lit > 0.5 ? colors.pen : colors.rule}`,
                background: lit > 0.5 ? colors.penSoft : colors.card,
                ...appear(frame, fps, at + 12 + i * 9, { distance: 14, from: "left" }),
              }}
            >
              <DocIcon w={26} color={lit > 0.5 ? colors.pen : colors.ink} />
              <div>
                <div style={{ fontFamily: fonts.mono, fontSize: 28, fontWeight: 600, color: lit > 0.5 ? colors.pen : colors.ink }}>{f.name}</div>
                <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft }}>{f.desc}</div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};

// ---- the source panel (caption 1) ----
const SRC = { x: 0, y: 40, w: 500 };
const SRC_LH = 36;
const SRC_TOP = 70;
const SRC_LINES: Array<[number | "", string]> = [
  [11, "## Approach"],
  [12, ""],
  [13, "1. Keep a `pending` map…"],
  [14, "2. A path is *ready* once"],
  ["", "   it has been quiet for"],
  ["", "   `debounce_seconds`"],
  ["", "   (default 90 s). Only…"],
  [15, "3. Skip zero-byte…"],
  [16, "4. Idempotency key is…"],
  [17, "5. Persist the longpoll…"],
];
const SRC_HL = { x: SRC.x, y: SRC.y + SRC_TOP + 2 * SRC_LH, w: SRC.w, h: 8 * SRC_LH };
const NUM_W = 60;

const Source: React.FC<{ at: number; opacity: number }> = ({ at, opacity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const hlP = progress(frame, at + 14, 12);
  const circleY = SRC_TOP + 6 * SRC_LH;
  const circleX = 24 + NUM_W + 3 * 25 * 0.6;
  return (
    <div style={{ position: "absolute", left: SRC.x, top: SRC.y, width: SRC.w, opacity, ...appear(frame, fps, at, { distance: 12 }) }}>
      <div
        style={{
          position: "relative",
          width: SRC.w,
          height: SRC_TOP + SRC_LINES.length * SRC_LH + 20,
          borderRadius: 14,
          background: colors.card,
          border: `2px solid ${colors.rule}`,
          boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
          overflow: "hidden",
        }}
      >
        <div style={{ height: 54, display: "flex", alignItems: "center", padding: "0 24px", background: colors.paperDeep, borderBottom: `2px solid ${colors.rule}` }}>
          <Mono weight={600}>review-plan.md</Mono>
        </div>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: SRC_TOP + 2 * SRC_LH,
            height: 8 * SRC_LH,
            background: `rgba(31,79,193,${0.1 * hlP})`,
            boxShadow: `inset 5px 0 0 rgba(31,79,193,${hlP})`,
          }}
        />
        {SRC_LINES.map(([n, t], i) => (
          <div
            key={i}
            style={{
              position: "absolute",
              left: 24,
              top: SRC_TOP + i * SRC_LH,
              height: SRC_LH,
              display: "flex",
              alignItems: "center",
              fontFamily: fonts.mono,
              fontSize: 25,
              whiteSpace: "pre",
            }}
          >
            <span style={{ width: NUM_W, color: typeof n === "number" && n >= 13 && hlP > 0.5 ? colors.pen : colors.inkFaint }}>{n}</span>
            <span style={{ color: colors.ink, fontWeight: i === 0 ? 700 : 400 }}>{t}</span>
          </div>
        ))}
        <PenCircle x={circleX + 8} y={circleY + 4} w={14 * 25 * 0.6} h={SRC_LH - 8} pad={5} at={at + 30} width={3.5} color={colors.pen} />
      </div>
      <div style={{ marginTop: 14, fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft }}>
        blocks are top-level: a1 points at the whole list, b7
      </div>
    </div>
  );
};
