/**
 * Chapter 12 · Sinks: where the review goes. The bundle fans out to five sink
 * kinds plus always-on pull; then the routing rule (reply_to, else the
 * profile default); then the safety rules (names only, allowed_repos, one
 * row per delivery).
 *
 * Facts: docs/spec.md §11, skill/inkloop/SKILL.md (unknown sink names fail).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Connector, DrawPath, appear, fadeIn, progress } from "../components";
import { colors, fonts, type } from "../theme";
import { At, DocIcon, FolderIcon, LockIcon, Mono, Serif } from "./parts/ch10to15/common";

export const meta = { id: "S12", chapter: "12", title: "Sinks: where the review goes" };

export const C = buildCaptions([
  { text: "Sinks push the review out. Five kinds, and pulling by id always works.", hold: 4.6 },
  { text: "An item names its sinks with reply_to. Otherwise the profile decides: review items wait to be pulled, read items go to Notion.", hold: 3.4 },
  { text: "A sender can only name a sink you configured. It can never hand the hub an arbitrary URL to post your notes to.", hold: 3.6 },
]);
export const durationInFrames = C.durationInFrames;

// ---- layout (content box 1728 x 690) ----
const LEFT_W = 520;
const ROW_X = 660;
const ROW_W = 1728 - ROW_X;
const ROW_H = 86;
const ROW_GAP = 12;
const BUNDLE = { x: 0, y: 0, w: LEFT_W, h: 200 };
const GATE_X = 600;

const SINKS = [
  { name: "github_pr_comment", desc: "one structured comment on context.repo / context.pr", gh: true },
  { name: "notion", desc: "a page under “AI inbox”: notes + the annotated PDF" },
  { name: "dropbox_folder", desc: "/Inkloop/outbox/<Title> [<docid>]/ annotated.pdf, notes.md, review.json" },
  { name: "webhook", desc: "a signed POST (Standard Webhooks) with links" },
  { name: "github_dispatch", desc: "repository_dispatch with the item id: starts a new agent run", gh: true },
  { name: "pull by id", desc: "always on: inkloop review <id>", pull: true },
];
const rowY = (i: number) => i * (ROW_H + ROW_GAP);

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  const bundleAt = c0 + 6;
  const rowsAt = c0 + 30;
  const rowStep = 22;
  // caption 1: routing
  const routeAt = c1 + 6;
  const replyLit = c1 + 40;
  const reviewLit = c1 + 150;
  const readLit = c1 + 210;
  // caption 2: safety
  const gateAt = c2 + 10;
  const rejectAt = c2 + 50;
  const ghTagAt = c2 + 150;
  const rowsNoteAt = c2 + 200;

  // which rows are lit by the routing beats (caption 1 only)
  const route = frame >= c2 ? -1 : frame >= readLit ? 1 : frame >= reviewLit ? 5 : frame >= replyLit ? 0 : -1;
  const fallbackLit = frame >= readLit + 20 && frame < c2;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="sinks" track={C}>
      {/* ============ bundle ============ */}
      <At x={BUNDLE.x} y={BUNDLE.y} w={BUNDLE.w} h={BUNDLE.h} at={bundleAt}>
        <div
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            borderRadius: 14,
            border: `2.5px solid ${colors.ink}`,
            background: colors.card,
            padding: "18px 24px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <FolderIcon w={46} />
            <Serif size={type.h3} weight={700}>
              review bundle
            </Serif>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
            {["summary.md", "review.json", "notes.md", "annotated.pdf"].map((f) => (
              <span key={f} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontFamily: fonts.mono, fontSize: type.small, color: colors.inkSoft }}>
                <DocIcon w={18} />
                {f}
              </span>
            ))}
          </div>
        </div>
      </At>

      {/* ============ outlets ============ */}
      {SINKS.map((s, i) => {
        const at = rowsAt + i * rowStep;
        const lit = route === i || (fallbackLit && i === 2);
        const y = rowY(i);
        return (
          <React.Fragment key={s.name}>
            <Connector
              from={[BUNDLE.x + BUNDLE.w + 6, BUNDLE.y + BUNDLE.h / 2]}
              to={[ROW_X - 10, y + ROW_H / 2]}
              at={at - 8}
              duration={14}
              width={lit ? 3.5 : 2.5}
              dashed={s.pull}
              color={lit ? colors.pen : colors.inkFaint}
              bend={0}
            />
            <SinkRow i={i} at={at} lit={lit} dashedLit={fallbackLit && i === 2} />
            {s.gh && (
              <div style={{ position: "absolute", right: 16, top: y + ROW_H / 2, transform: "translateY(-50%)" }}>
                <div style={{ ...appear(frame, fps, ghTagAt + (i === 4 ? 10 : 0), { distance: 8 }) }}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 8,
                      fontFamily: fonts.mono,
                      fontSize: type.small,
                      color: colors.red,
                      background: colors.redSoft,
                      border: `2px solid ${colors.red}`,
                      borderRadius: 8,
                      padding: "2px 10px",
                    }}
                  >
                    <LockIcon size={22} color={colors.red} fill={colors.card} />
                    allowed_repos
                  </span>
                </div>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* ============ caption 1: routing ============ */}
      <At x={0} y={232} w={LEFT_W} at={routeAt}>
        <div
          style={{
            boxSizing: "border-box",
            borderRadius: 14,
            border: `2px solid ${colors.rule}`,
            background: colors.card,
            padding: "18px 24px",
          }}
        >
          <Serif size={30} weight={700}>
            Which sinks?
          </Serif>
          <RouteLine at={routeAt + 20} lit={route === 0}>
            <Mono color={colors.pen} weight={600}>
              reply_to
            </Mono>
            <Serif size={type.small}>on the item: those sinks</Serif>
          </RouteLine>
          <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, marginTop: 14, opacity: fadeIn(frame, routeAt + 70) }}>
            otherwise, the profile default:
          </div>
          <RouteLine at={reviewLit - 10} lit={route === 5}>
            <Mono weight={600}>review</Mono>
            <Serif size={type.small}>→ pull only</Serif>
          </RouteLine>
          <RouteLine at={readLit - 10} lit={route === 1}>
            <Mono weight={600}>read</Mono>
            <Serif size={type.small}>→ notion, else dropbox_folder</Serif>
          </RouteLine>
        </div>
      </At>

      {/* ============ caption 2: safety ============ */}
      {/* gate on the connectors */}
      <DrawPath d={`M ${GATE_X} -6 L ${GATE_X} ${rowY(5) + ROW_H + 6}`} at={gateAt} duration={20} color={colors.red} width={3} dashed />
      <Reject at={rejectAt} />
      <div
        style={{
          position: "absolute",
          right: 0,
          top: rowY(5) + ROW_H + 14,
          fontFamily: fonts.serif,
          fontStyle: "italic",
          fontSize: type.small,
          color: colors.inkSoft,
          opacity: fadeIn(frame, rowsNoteAt),
        }}
      >
        each delivery is its own row, with its own retries
      </div>
    </SceneFrame>
  );
};

const SinkRow: React.FC<{ i: number; at: number; lit: boolean; dashedLit: boolean }> = ({ i, at, lit, dashedLit }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = SINKS[i];
  const y = rowY(i);
  const border = lit ? colors.pen : colors.rule;
  return (
    <div
      style={{
        position: "absolute",
        left: ROW_X,
        top: y,
        width: ROW_W,
        height: ROW_H,
        boxSizing: "border-box",
        borderRadius: 12,
        border: `2.5px ${s.pull || dashedLit ? "dashed" : "solid"} ${border}`,
        background: lit ? colors.penSoft : colors.card,
        boxShadow: lit ? `0 0 0 5px ${colors.penSoft}` : "0 3px 10px rgba(60,45,20,0.06)",
        padding: "8px 20px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        ...appear(frame, fps, at, { distance: 12, from: "left" }),
      }}
    >
      <div style={{ fontFamily: fonts.mono, fontSize: 28, fontWeight: 700, color: lit ? colors.pen : colors.ink, lineHeight: 1.15 }}>{s.name}</div>
      <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, lineHeight: 1.25, whiteSpace: "nowrap" }}>{s.desc}</div>
    </div>
  );
};

const RouteLine: React.FC<{ at: number; lit: boolean; children: React.ReactNode }> = ({ at, lit, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div
      style={{
        display: "flex",
        alignItems: "baseline",
        gap: 12,
        marginTop: 10,
        padding: "4px 10px",
        marginLeft: -10,
        borderRadius: 8,
        background: lit ? colors.penSoft : "transparent",
        ...appear(frame, fps, at, { distance: 8 }),
      }}
    >
      {children}
    </div>
  );
};

/** A sender tries to name a URL as a sink: rejected at the gate. */
const Reject: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const strike = progress(frame, at + 30, 12);
  return (
    <At x={0} y={560} w={572} at={at}>
      <div
        style={{
          boxSizing: "border-box",
          borderRadius: 12,
          border: `2.5px dashed ${colors.red}`,
          background: colors.redSoft,
          padding: "8px 18px",
        }}
      >
        <div style={{ position: "relative", display: "inline-block" }}>
          <Mono size={type.small} color={colors.ink}>
            reply_to: ["https://…"]
          </Mono>
          <div style={{ position: "absolute", left: -4, top: "52%", height: 3, width: `${strike * 104}%`, background: colors.red }} />
        </div>
        <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.red, marginTop: 2, whiteSpace: "nowrap", ...appear(frame, fps, at + 40, { distance: 6 }) }}>
          rejected: not a sink configured on the hub
        </div>
      </div>
    </At>
  );
};
