/**
 * Chapter 09 · Reading the ink: geometry first. The deterministic half:
 * .mark -> TypeScript parser -> per-page ink mask; form fields hit-tested
 * with real coverage numbers (regions.json); then clustering shown on the
 * real analyser output (overview-p1.png, synthetic ink) with each cluster's
 * zone and blocks.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, DoneTick, DrawPath, InkPage1, InkPage2, Node, TabletPage, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius } from "../theme";
import { DONE_BOX, P1 } from "../pageGeometry";
import { DocIcon, M, Mark, Phase, StateBadge, pageMap } from "./parts/ch04to09/helpers";

export const meta = { id: "S09", chapter: "09", title: "Reading the ink: geometry first" };

export const C = buildCaptions([
  { text: "Interpretation has two halves. The first is deterministic: no model involved.", hold: 1 },
  { text: "The sidecar is parsed in TypeScript into a pixel mask per page. Form fields are hit-tested first: is this box empty, marked, or ambiguous?", hold: 3.5 },
  { text: "The remaining ink is grouped into clusters by proximity. Each cluster knows if it is in the margin or on the text, and which printed blocks it overlaps.", hold: 3 },
  { text: "This is real analyser output, on synthetic strokes. The thresholds have not yet been tuned on your handwriting.", hold: 2.5 },
]);
export const durationInFrames = C.durationInFrames;

/* real numbers from public/assets/regions.json */
const FIELDS = [
  { id: "cb3", kind: "checkbox", page: 2 as const, coverage: "0.12", state: "marked" as const, view: { x: 127, y: 1533, w: 100, h: 100 } },
  { id: "done-p3", kind: "Done box", page: 3 as const, coverage: "0.065", state: "marked" as const, view: { x: DONE_BOX.x - 14, y: DONE_BOX.y - 14, w: 120, h: 120 } },
  { id: "done-p1", kind: "Done box", page: 1 as const, coverage: "0", state: "empty" as const, view: { x: DONE_BOX.x - 14, y: DONE_BOX.y - 14, w: 120, h: 120 } },
];

const CLUSTERS = [
  { id: "p1c1", zone: "body", block: "b4", bbox: { x: 498, y: 1119, w: 254, h: 79 }, side: "left" as const },
  { id: "p1c2", zone: "margin", block: "b4", bbox: { x: 1523, y: 1128, w: 330, h: 42 }, side: "right" as const },
  { id: "p1c3", zone: "body", block: "b7", bbox: { x: 248, y: 1844, w: 796, h: 5 }, side: "left" as const },
  { id: "p1c4", zone: "margin", block: "b7", bbox: { x: 1523, y: 1878, w: 212, h: 42 }, side: "right" as const },
];

// overview layout
const OV = { x: 620, y: 20, w: 420 };
const OVM = pageMap(OV.x, OV.y, OV.w);

// mask layout (caption 2)
const MASK = { x: 430, y: 66, w: 420 };

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="interpret" track={C}>
      {/* ============ caption 1: two halves ============ */}
      <Phase from={0} to={c1 - 4}>
        <Half x={0} n="1" title="Geometry" lines={["deterministic", "no model involved"]} at={c0 + 6} active />
        <Half x={904} n="2" title="Vision models" lines={["only for what geometry cannot do", "next chapter"]} at={c0 + 30} />
      </Phase>

      {/* small persistent header for the rest */}
      <div style={{ position: "absolute", left: 0, top: -6, display: "flex", alignItems: "center", gap: 14, opacity: fadeIn(frame, c1 + 4, 12) }}>
        <Chip tone="pen" solid size={26}>
          half 1 · geometry
        </Chip>
        <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.inkSoft }}>deterministic, no model</span>
      </div>

      {/* ============ caption 2: parse + fields ============ */}
      <Phase from={c1} to={c2 - 4}>
        <ParseColumn at={c1 + 6} />
        <MaskPage at={c1 + 60} />
        <FieldRows at={c1 + 160} />
      </Phase>

      {/* ============ captions 3-4: clusters on real analyser output ============ */}
      <Phase from={c2}>
        <div style={{ position: "absolute", left: OV.x, top: OV.y, ...appear(frame, fps, c2 + 4, { distance: 16 }) }}>
          <TabletPage src="assets/overview-p1.png" width={OV.w} tint={false}>
            <BlockWash r={P1.b4} at={c2 + 250} />
            <BlockWash r={P1.b7} at={c2 + 268} />
          </TabletPage>
        </div>
        <div style={{ position: "absolute", left: 0, top: 84, ...appear(frame, fps, c2 + 14, { distance: 8 }) }}>
          <Chip tone="red" size={27}>
            real analyser output, synthetic ink
          </Chip>
        </div>
        {CLUSTERS.map((c, i) => (
          <ClusterTag key={c.id} c={c} at={c2 + 100 + i * 34} />
        ))}
        <Rules at={c2 + 30} />
        <Verdict at={c3 + 16} />
      </Phase>
    </SceneFrame>
  );
};

/* ------------------------------------------------------------------ */

const Half: React.FC<{ x: number; n: string; title: string; lines: string[]; at: number; active?: boolean }> = ({ x, n, title, lines, at, active }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: 150,
        width: 824,
        height: 300,
        boxSizing: "border-box",
        padding: "36px 44px",
        borderRadius: radius.card,
        background: colors.card,
        border: `3px solid ${active ? colors.pen : colors.rule}`,
        boxShadow: active ? `0 0 0 8px ${colors.penSoft}, 0 12px 30px rgba(60,45,20,0.08)` : "0 12px 30px rgba(60,45,20,0.06)",
        ...appear(frame, fps, at, { distance: 18 }),
        opacity: (appear(frame, fps, at).opacity as number) * (active ? 1 : 0.6),
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 20 }}>
        <span style={{ fontFamily: fonts.mono, fontWeight: 700, fontSize: 54, color: active ? colors.pen : colors.inkFaint }}>{n}</span>
        <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 60, color: active ? colors.ink : colors.inkSoft }}>{title}</span>
      </div>
      <div style={{ marginTop: 26, display: "flex", flexDirection: "column", gap: 10 }}>
        {lines.map((l, i) => (
          <div key={l} style={{ fontFamily: fonts.serif, fontSize: 36, color: active ? colors.ink : colors.inkSoft, ...appear(frame, fps, at + 16 + i * 12, { distance: 8 }) }}>
            {l}
          </div>
        ))}
      </div>
    </div>
  );
};

const ParseColumn: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const W = 360;
  return (
    <>
      <div style={{ position: "absolute", left: 0, top: 70, width: W, display: "flex", justifyContent: "center", alignItems: "center", gap: 12, ...appear(frame, fps, at, { distance: 10 }) }}>
        <DocIcon size={40} color={colors.pen} />
        <span style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.pen }}>&lt;name&gt;.pdf.mark</span>
      </div>
      <Connector from={[W / 2, 124]} to={[W / 2, 170]} at={at + 12} duration={10} />
      <Node x={0} y={176} w={W} h={130} label="TypeScript parser" size={32} subtitle={<>RATTA_RLE layers</>} at={at + 18} active />
      <Connector from={[W / 2, 312]} to={[W / 2, 358]} at={at + 34} duration={10} />
      <div style={{ position: "absolute", left: 0, top: 364, width: W, textAlign: "center", fontFamily: fonts.serif, fontSize: 30, lineHeight: 1.25, color: colors.ink, ...appear(frame, fps, at + 40, { distance: 10 }) }}>
        one alpha mask per page,
        <br />
        at device resolution:
        <br />
        <M>1920 × 2560</M>
      </div>
      <div style={{ position: "absolute", left: 0, top: 498, width: W, display: "flex", gap: 12, alignItems: "flex-start", ...appear(frame, fps, at + 70, { distance: 10 }) }}>
        <div style={{ marginTop: 2 }}>
          <Mark kind="tick" size={30} p={progress(frame, at + 80, 10)} />
        </div>
        <div style={{ fontFamily: fonts.serif, fontSize: 26, lineHeight: 1.3, color: colors.inkSoft }}>
          pixel-identical to supernotelib on 66 pages from 30 public device files, Manta files included
        </div>
      </div>
    </>
  );
};

/** Page 1: first the bare ink mask (on a transparency checker), then the page under it. */
const MaskPage: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pageIn = progress(frame, at + 70, 20);
  const checker = "repeating-conic-gradient(#E4E0D6 0% 25%, #F6F4EE 0% 50%) 0 0 / 80px 80px";
  const done = DONE_BOX;
  return (
    <div style={{ position: "absolute", left: MASK.x, top: MASK.y, ...appear(frame, fps, at, { distance: 14 }) }}>
      <TabletPage page={1} width={MASK.w}>
        <div style={{ position: "absolute", inset: 0, background: checker, opacity: 1 - pageIn }} />
        <InkPage1 at={at - 200} width={14} />
        {/* the Done field outlined */}
        <DrawPath d={`M ${done.x - 20} ${done.y - 20} h ${done.w + 40} v ${done.h + 40} h ${-done.w - 40} Z`} at={at + 110} duration={14} color={colors.red} width={10} />
      </TabletPage>
      <div style={{ position: "relative", height: 40, marginTop: 12, fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft }}>
        <div style={{ position: "absolute", inset: 0, textAlign: "center", opacity: 1 - pageIn }}>the ink mask alone</div>
        <div style={{ position: "absolute", inset: 0, textAlign: "center", opacity: pageIn }}>mask over page 1</div>
      </div>
    </div>
  );
};

const FieldRows: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const X = 910;
  const SZ = 132;
  return (
    <>
      <div style={{ position: "absolute", left: X, top: 60, fontFamily: fonts.serif, fontWeight: 700, fontSize: 36, color: colors.ink, ...appear(frame, fps, at, { distance: 10 }) }}>
        Fields first: how much ink is in the box?
      </div>
      {FIELDS.map((f, i) => {
        const a = at + 20 + i * 40;
        return (
          <div key={f.id} style={{ position: "absolute", left: X, top: 130 + i * (SZ + 34), display: "flex", gap: 28, alignItems: "center", ...appear(frame, fps, a, { distance: 12, from: "left" }) }}>
            <TabletPage page={f.page} width={SZ} height={SZ} view={f.view}>
              {f.id === "cb3" && <InkPage2 at={a - 30} width={12} />}
              {f.id === "done-p3" && <DoneTick at={a - 30} width={12} />}
            </TabletPage>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.inkSoft }}>
                {f.id} <span style={{ fontFamily: fonts.serif, fontStyle: "italic" }}>· {f.kind}, page {f.page}</span>
              </div>
              <div style={{ fontFamily: fonts.mono, fontSize: 30, color: colors.ink }}>
                coverage <span style={{ fontWeight: 700, color: f.state === "marked" ? colors.pen : colors.ink }}>{f.coverage}</span>
              </div>
              <StateBadge state={f.state} at={a + 24} size={26} />
            </div>
          </div>
        );
      })}
    </>
  );
};

const ClusterTag: React.FC<{ c: (typeof CLUSTERS)[number]; at: number }> = ({ c, at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const b = OVM.rect(c.bbox);
  const cy = b.y + b.h / 2;
  const left = c.side === "left";
  const tagX = left ? 210 : 1100;
  const tagW = 330;
  const tagY = cy - 24;
  const lineFrom: [number, number] = left ? [tagX + tagW + 6, cy] : [tagX - 6, cy];
  const lineTo: [number, number] = left ? [b.x - 4, cy] : [b.x + b.w + 4, cy];
  return (
    <>
      <DrawPath d={`M ${lineFrom[0]} ${lineFrom[1]} L ${lineTo[0]} ${lineTo[1]}`} at={at + 6} duration={12} color={colors.red} width={2.5} />
      <div style={{ position: "absolute", left: tagX, top: tagY, width: tagW, display: "flex", justifyContent: left ? "flex-end" : "flex-start", ...appear(frame, fps, at, { distance: 10, from: left ? "right" : "left" }) }}>
        <span
          style={{
            fontFamily: fonts.mono,
            fontSize: 28,
            lineHeight: 1,
            padding: "10px 14px",
            borderRadius: radius.chip,
            border: `2px solid ${colors.red}`,
            background: colors.card,
            color: colors.ink,
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: colors.red, fontWeight: 700 }}>{c.id}</span> {c.zone} → <span style={{ color: colors.pen, fontWeight: 700 }}>{c.block}</span>
        </span>
      </div>
    </>
  );
};

const Rules: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rules: React.ReactNode[] = [
    <>fields are hit-tested first</>,
    <>the rest is grouped by proximity</>,
    <>each cluster: margin, body or both</>,
    <>plus the printed blocks it overlaps</>,
  ];
  return (
    <div style={{ position: "absolute", left: 0, top: 480, width: 560, display: "flex", flexDirection: "column", gap: 10 }}>
      {rules.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 14, alignItems: "baseline", fontFamily: fonts.serif, fontSize: 30, color: colors.ink, ...appear(frame, fps, at + i * 16, { distance: 10, from: "left" }) }}>
          <span style={{ fontFamily: fonts.mono, fontSize: 26, color: colors.red, fontWeight: 700 }}>{i + 1}</span>
          <span>{r}</span>
        </div>
      ))}
    </div>
  );
};

const Verdict: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: 1100, top: 470, width: 628 }}>
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start", ...appear(frame, fps, at, { distance: 10, from: "left" }) }}>
        <div style={{ marginTop: 4 }}>
          <Mark kind="open" size={30} />
        </div>
        <div style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.3, color: colors.ink }}>
          thresholds tuned on synthetic strokes only, <span style={{ color: colors.red }}>not yet on your handwriting</span>
        </div>
      </div>
      <div style={{ marginTop: 26, fontFamily: fonts.serif, fontWeight: 700, fontSize: 46, lineHeight: 1.15, color: colors.pen, ...appear(frame, fps, at + 40, { distance: 12 }) }}>
        Models never decide geometry.
      </div>
    </div>
  );
};

/** Pen-blue wash over a printed block on the overview page (page px). */
const BlockWash: React.FC<{ r: { x: number; y: number; w: number; h: number }; at: number }> = ({ r, at }) => {
  const frame = useCurrentFrame();
  const o = fadeIn(frame, at, 14);
  return <div style={{ position: "absolute", left: r.x - 16, top: r.y - 12, width: r.w + 32, height: r.h + 24, background: `rgba(31,79,193,${0.1 * o})`, border: `8px solid rgba(31,79,193,${0.55 * o})`, borderRadius: 12 }} />;
};
