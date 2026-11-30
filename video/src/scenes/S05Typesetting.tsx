/**
 * Chapter 05 · Typesetting. Markdown -> Typst (WASM, in a Worker) -> a real
 * 3:4 page; then the form features (checkbox, answer box, Done box) as zooms
 * of the real pages; the three pages fanned out; and finally the layout map
 * tying a block on the page back to its source lines.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import {
  SceneFrame,
  buildCaptions,
  Chip,
  CodeBlock,
  Connector,
  DoneTick,
  DrawPath,
  HandNote,
  InkPage1,
  InkPage2,
  InkPage3,
  Node,
  PenArrow,
  TabletPage,
  appear,
  fadeIn,
  progress,
} from "../components";
import { colors, fonts } from "../theme";
import { NOTE_MARGIN, P1 } from "../pageGeometry";
import { Phase, Text, pageMap } from "./parts/ch04to09/helpers";
import { MdCard, MdRow } from "./parts/ch04to09/MdCard";
import { lines } from "../narration";

export const meta = { id: "S05", chapter: "05", title: "Typesetting" };

// Line 4 carries the whole layout-map story (outputs, block -> JSON, stroke -> lines), so it gets a short hold.
export const C = buildCaptions(lines("S05", [0, 0, 0, 0.4]), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

/* ---------------- phase 1 + 2 layout ---------------- */
const MD = { x: 0, y: 40, w: 690 };
const TYPST = { x: 770, y: 120, w: 300, h: 170 };
const PAGE1 = { x: 1196, y: 56, w: 420 };
const PG = pageMap(PAGE1.x, PAGE1.y, PAGE1.w);
const PAGE_H = (PAGE1.w * 4) / 3;
const CROP_X = 1150;
const CROP_W = 578;

const MD_ROWS: MdRow[] = [
  { n: 13, text: "1. Keep a `pending` map keyed…" },
  { n: 14, text: "2. A path is *ready* once it has" },
  { text: "   been quiet for `debounce_seconds`" },
  { text: "   (default 90 s). Only then…" },
  { n: 15, text: "3. Skip zero-byte sidecars…" },
  { gap: true, text: "" },
  { n: 40, text: "- [ ] Hash-based idempotency on…" },
  { gap: true, text: "" },
  { n: 48, text: "```answer lines=3" },
  { n: 49, text: "Which debounce window should we…" },
  { n: 50, text: "```" },
];

/* ---------------- phase 4 + 5 layout ---------------- */
const MAP_PAGE = { x: 0, y: 40, w: 420 };
const MP = pageMap(MAP_PAGE.x, MAP_PAGE.y, MAP_PAGE.w);
const JSON_CARD = { x: 470, y: 84, w: 700 };
const MD2 = { x: 1238, y: 84, w: 490 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);

  // line 2 (form features): each crop on the words that name it
  const cbAt = c1 + 4; // "Task lists become boxes you can tick"
  const ansAt = c1 + 84; // "an answer block becomes a ruled box"
  const doneAt = c1 + 196; // "and every page gets a Done box"
  // line 4 (layout map) beats
  const strokeAt = c3 + 104; // "which later turns a pen stroke"
  const linesAt = c3 + 140; // "into a line range in your markdown"

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="typeset" track={C}>
      {/* ============ phases 1-2: source -> Typst -> page ============ */}
      <Phase from={0} to={c2 - 6}>
        <MdCard
          rows={MD_ROWS}
          title="review-plan.md"
          at={c0 + 4}
          {...MD}
          highlights={[
            { lines: [40], from: cbAt, to: c2 },
            { lines: [48, 49, 50], from: ansAt, to: c2 },
          ]}
        />
        <Connector from={[MD.x + MD.w + 10, TYPST.y + TYPST.h / 2]} to={[TYPST.x - 10, TYPST.y + TYPST.h / 2]} at={c0 + 14} duration={12} />
        <Node x={TYPST.x} y={TYPST.y} w={TYPST.w} h={TYPST.h} label="Typst" subtitle={<>compiled to WebAssembly, in a Worker</>} at={c0 + 20} active />
        {/* quiet detail while "Everything is re-typeset" is said */}
        <EngineFacts at={c0 + 30} stagger={7} />
        {/* page 1 with dimensions (line 1), then crops (line 2) */}
        <Phase from={c0 + 32} to={c1}>
          <Connector from={[TYPST.x + TYPST.w + 10, TYPST.y + TYPST.h / 2]} to={[PAGE1.x - 14, TYPST.y + TYPST.h / 2]} at={c0 + 32} duration={10} />
          <div style={{ position: "absolute", left: PAGE1.x, top: PAGE1.y, ...appear(frame, fps, c0 + 38, { distance: 18 }) }}>
            <TabletPage page={1} width={PAGE1.w} />
          </div>
          {/* "for the Manta's 3:4 screen" */}
          <Dimensions at={c0 + 64} />
          {/* "with a wide margin left free for notes" */}
          <MarginCallout at={c0 + 126} />
        </Phase>
        <Phase from={c1 + 4}>
          <Crop label={<>task list → a box you can tick</>} y={24} h={101} view={{ x: 110, y: 1538, w: 900, h: 158 }} page={2} at={cbAt} fadeRight>
            <InkPage2 at={cbAt + 40} width={14} />
          </Crop>
          <Crop label={<>answer block → a ruled box</>} y={196} h={181} view={{ x: 120, y: 200, w: 1360, h: 440 }} page={3} at={ansAt}>
            <InkPage3 at={ansAt + 40} />
          </Crop>
          <Crop label={<>every page → a Done box</>} y={447} h={159} view={{ x: 1250, y: 2390, w: 600, h: 170 }} page={1} at={doneAt}>
            <DoneTick at={doneAt + 26} width={10} />
          </Crop>
        </Phase>
      </Phase>

      {/* ============ phase 3: the real pages ============ */}
      <Phase from={c2} to={c3 - 4}>
        <RealPages at={c2} />
      </Phase>

      {/* ============ phases 4-5: layout map ============ */}
      <Phase from={c3}>
        <div style={{ position: "absolute", left: MAP_PAGE.x, top: MAP_PAGE.y, ...appear(frame, fps, c3, { distance: 16 }) }}>
          <TabletPage page={1} width={MAP_PAGE.w}>
            <BlockOutline at={c3 + 48} />
            <InkPage1 at={strokeAt} parts={["a1"]} />
          </TabletPage>
        </div>
        <Text x={MAP_PAGE.x} y={MAP_PAGE.y + MAP_PAGE.w * (4 / 3) + 10} w={MAP_PAGE.w} size={26} font="mono" color={colors.inkSoft} align="center" at={c3 + 6}>
          doc.pdf · page 1
        </Text>
        {/* outputs */}
        <div style={{ position: "absolute", left: JSON_CARD.x, top: 14, display: "flex", gap: 12, alignItems: "center" }}>
          <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.inkSoft, opacity: fadeIn(frame, c3 + 8, 12) }}>outputs</span>
          {["doc.pdf", "pages/p001.png…", "layout.json"].map((f, i) => (
            // "Next to the PDF it writes a layout map"
            <span key={f} style={appear(frame, fps, c3 + [8, 16, 40][i], { distance: 10 })}>
              <Chip tone={i === 2 ? "pen" : "ink"} solid={i === 2}>
                {f}
              </Chip>
            </span>
          ))}
        </div>
        <div style={{ position: "absolute", left: JSON_CARD.x, top: JSON_CARD.y }}>
          <CodeBlock
            title="layout.json"
            width={JSON_CARD.w}
            lineNumbers={false}
            size={26}
            at={c3 + 44}
            stagger={3}
            highlight={[2, 3]}
            highlightAt={linesAt - 6}
            lines={[
              '{ "id": "b7", "page": 1, "type": "list",',
              '  "src": { "start_line": 13,',
              '           "end_line": 17 } }',
              " ",
              '{ "id": "cb3", "kind": "checkbox",',
              '  "page": 2,',
              '  "rect_pt": { "x": 36, "y": 373.56,',
              '               "w": 13, "h": 13 } }',
            ]}
          />
        </div>
        {/* block on the page -> its JSON entry */}
        <Connector from={[MP.px(1470), MP.py(1760)]} to={[JSON_CARD.x - 8, JSON_CARD.y + 100]} at={c3 + 70} duration={14} color={colors.pen} bend={-0.15} width={2.5} />

        {/* end of line 4: the source lines */}
        <MdCard
          rows={[
            { n: 13, text: "1. Keep a `pending` map…" },
            { n: 14, text: "2. A path is *ready*…" },
            { n: 15, text: "3. Skip zero-byte…" },
            { n: 16, text: "4. Idempotency key…" },
            { n: 17, text: "5. Persist the longpoll…" },
          ]}
          title="review-plan.md"
          at={linesAt - 18}
          {...MD2}
          highlights={[{ lines: [13, 14, 15, 16, 17], from: linesAt + 14 }]}
        />
        <Connector from={[JSON_CARD.x + JSON_CARD.w + 8, JSON_CARD.y + 150]} to={[MD2.x - 8, MD2.y + 150]} at={linesAt} duration={10} color={colors.pen} width={3} />
        {/* the pixel -> lines story along the bottom */}
        <HandNote x={JSON_CARD.x + 20} y={548} text={"a stroke at pixel (640, 2020) → b7 → lines 13 to 17  "} size={50} at={linesAt + 10} duration={56} color={colors.pen} rotate={-1} />
        <PenArrow from={[1676, 560]} to={[1640, MD2.y + 300]} bend={0.2} at={linesAt + 66} duration={16} width={4} color={colors.pen} />
      </Phase>
    </SceneFrame>
  );
};

/** Engine facts listed under the Typst node. */
const EngineFacts: React.FC<{ at: number; stagger?: number }> = ({ at, stagger = 14 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const facts: React.ReactNode[] = [
    <>markdown → mdast (remark-gfm) → Typst markup</>,
    <>its own emitter, no pandoc</>,
    <>HTML: Readability first</>,
    <>a foreign PDF: each page placed beside the note margin</>,
    <>no remote fetches</>,
  ];
  return (
    <div style={{ position: "absolute", left: TYPST.x - 6, top: TYPST.y + TYPST.h + 28, width: 350, display: "flex", flexDirection: "column", gap: 12 }}>
      {facts.map((f, i) => (
        <div key={i} style={{ display: "flex", gap: 10, fontFamily: fonts.serif, fontSize: 26, lineHeight: 1.25, color: colors.inkSoft, ...appear(frame, fps, at + i * stagger, { distance: 10, from: "left" }) }}>
          <span style={{ color: colors.pen }}>·</span>
          <span>{f}</span>
        </div>
      ))}
    </div>
  );
};

/** Width / height dimension lines around page 1. */
const Dimensions: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const x0 = PAGE1.x;
  const x1 = PAGE1.x + PAGE1.w;
  const y0 = PAGE1.y;
  const y1 = PAGE1.y + PAGE_H;
  const tick = (x: number, y: number, vertical: boolean) => (vertical ? `M ${x - 8} ${y} L ${x + 8} ${y}` : `M ${x} ${y - 8} L ${x} ${y + 8}`);
  const ty = y0 - 22;
  const rx = x1 + 22;
  const label: React.CSSProperties = { position: "absolute", fontFamily: fonts.mono, fontSize: 26, color: colors.ink, background: colors.paper, padding: "0 8px", whiteSpace: "nowrap" };
  return (
    <>
      <DrawPath d={`M ${x0} ${ty} L ${x1} ${ty}`} at={at} duration={14} color={colors.ink} width={2} />
      <DrawPath d={tick(x0, ty, false) + " " + tick(x1, ty, false)} at={at} duration={6} color={colors.ink} width={2} />
      <div style={{ ...label, left: (x0 + x1) / 2, top: ty, transform: "translate(-50%, -50%)", opacity: fadeIn(frame, at + 8, 10) }}>1920 px</div>
      <DrawPath d={`M ${rx} ${y0} L ${rx} ${y1}`} at={at + 10} duration={16} color={colors.ink} width={2} />
      <DrawPath d={tick(rx, y0, true) + " " + tick(rx, y1, true)} at={at + 10} duration={6} color={colors.ink} width={2} />
      <div style={{ ...label, left: rx, top: (y0 + y1) / 2, transform: "translate(-50%, -50%) rotate(90deg)", opacity: fadeIn(frame, at + 20, 10) }}>2560 px</div>
      <div style={{ position: "absolute", left: x0, width: PAGE1.w, top: y1 + 14, textAlign: "center", fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft, opacity: fadeIn(frame, at + 34, 12) }}>
        3:4 · 460.8 × 614.4 pt
      </div>
    </>
  );
};

/** The 110 pt note margin, shaded and labelled. */
const MarginCallout: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const r = PG.rect(NOTE_MARGIN);
  const p = progress(frame, at, 18);
  return (
    <>
      <div style={{ position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h * p, background: "rgba(31,79,193,0.12)", borderLeft: `3px dashed ${colors.pen}` }} />
      <div
        style={{
          position: "absolute",
          left: r.x + r.w / 2,
          top: r.y + r.h * 0.42,
          transform: "translate(-50%, -50%) rotate(-90deg)",
          fontFamily: fonts.mono,
          fontWeight: 700,
          fontSize: 28,
          color: colors.pen,
          whiteSpace: "nowrap",
          opacity: fadeIn(frame, at + 14, 12),
        }}
      >
        110 pt note margin
      </div>
    </>
  );
};

/** A zoomed crop of a real page with a label above it. */
const Crop: React.FC<{
  label: React.ReactNode;
  y: number;
  h: number;
  view: { x: number; y: number; w: number; h: number };
  page: 1 | 2 | 3;
  at: number;
  fadeRight?: boolean;
  children?: React.ReactNode;
}> = ({ label, y, h, view, page, at, fadeRight, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: CROP_X, top: y, width: CROP_W, ...appear(frame, fps, at, { distance: 16, from: "left" }) }}>
      <div style={{ fontFamily: fonts.mono, fontSize: 27, color: colors.pen, marginBottom: 10, whiteSpace: "nowrap" }}>{label}</div>
      <TabletPage page={page} width={CROP_W} height={h} view={view} style={fadeRight ? { WebkitMaskImage: "linear-gradient(to right, black 82%, transparent 100%)" } : undefined}>
        {children}
      </TabletPage>
    </div>
  );
};

/** The three real pages fanned out. */
const RealPages: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const W = 390;
  const H = (W * 4) / 3;
  const cx = 1728 / 2;
  const spread = 450;
  return (
    <>
      {([1, 2, 3] as const).map((p, i) => {
        const t = progress(frame, at + 4 + i * 6, 26);
        const x = cx - W / 2 + (i - 1) * spread * t;
        const rot = (i - 1) * 3 * t;
        return (
          <div key={p} style={{ position: "absolute", left: x, top: 10 + Math.abs(i - 1) * 14 * t, transform: `rotate(${rot}deg)`, zIndex: i === 1 ? 2 : 1, opacity: fadeIn(frame, at + i * 6, 10) }}>
            <TabletPage page={p} width={W} />
          </div>
        );
      })}
      <div style={{ position: "absolute", left: 0, right: 0, top: 10 + H + 34, display: "flex", justifyContent: "center", gap: 16, alignItems: "center", ...appear(frame, fps, at + 34, { distance: 10 }) }}>
        <Chip tone="red" size={28}>
          real output
        </Chip>
        <span style={{ fontFamily: fonts.serif, fontSize: 30, color: colors.inkSoft }}>
          of <span style={{ fontFamily: fonts.mono, fontSize: 28 }}>packages/render</span> for the test fixture: 3 pages in about 0.2 s, locally
        </span>
      </div>
    </>
  );
};

/** Block b7 outlined on page 1 (page px). */
const BlockOutline: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const r = P1.b7;
  const pad = 20;
  const d = `M ${r.x - pad} ${r.y - pad} H ${r.x + r.w + pad} V ${r.y + r.h + pad} H ${r.x - pad} Z`;
  return (
    <>
      <div style={{ position: "absolute", left: r.x - pad, top: r.y - pad, width: r.w + pad * 2, height: r.h + pad * 2, background: `rgba(31,79,193,${0.1 * fadeIn(frame, at + 10, 14)})` }} />
      <DrawPath d={d} at={at} duration={24} color={colors.pen} width={10} />
      <div
        style={{
          position: "absolute",
          left: r.x + r.w + pad + 24,
          top: r.y - pad,
          fontFamily: fonts.mono,
          fontWeight: 700,
          fontSize: 120,
          color: colors.pen,
          opacity: fadeIn(frame, at + 14, 12),
        }}
      >
        b7
      </div>
    </>
  );
};

