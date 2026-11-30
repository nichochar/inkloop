/**
 * Chapter 15 · Using it: the CLI. One terminal screen (send a file, send a
 * URL, status, review --download) typed in step with line 0, then the agent
 * skill's three rules on line 1.
 *
 * Output formats from apps/cli/src/commands/{send,items,review}.ts; profile
 * defaults, idempotency, exit codes and token scopes from apps/cli/README.md;
 * rules from skill/inkloop/SKILL.md. Ids other than the running example's
 * are illustrative.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Ledger, Terminal, appear, fadeIn, progress } from "../components";
import { lines } from "../narration";
import type { TerminalStep } from "../components";
import { colors, fonts, type } from "../theme";
import { Mono, Serif } from "./parts/ch10to15/common";

export const meta = { id: "S15", chapter: "15", title: "Using it: the CLI" };

export const C = buildCaptions(lines("S15"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

const TERM_W = 1220;
const TERM_H = 720;
const NOTES_X = 1262;
const NOTES_W = 1728 - NOTES_X;
const CF = 0.75; // frames per typed character (fast: in step with the narration)

const ID = "itm_3f9c2a1b7e0d4c5a6b7c";

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1] = [0, 1].map(C.cue);

  // One screen, typed in step with line 0: "send a file" (~3.5 s), "or a URL"
  // (~4.4 s), "check status" (~5.8 s), "and download the review" (~6.8 s).
  const sendAt = c0 + 66;
  const urlAt = c0 + 103;
  const statusAt = c0 + 141;
  const reviewAt = c0 + 180;
  const steps: TerminalStep[] = [
    { cmd: "inkloop send plan.md --kind plan", output: [`${ID}  ae0a8a  received`], at: sendAt },
    { cmd: "inkloop send https://example.com/essay", output: ["itm_5e8b0a7d3c2f14e6a9b1  d07e2a  received"], at: urlAt },
    {
      cmd: `inkloop status ${ID}`,
      output: [
        ID,
        "  status  annotating for 3h: ink seen, but no Done yet: tick a",
        "          Done box on any page (or run inkloop done)",
        "  events",
        "    5h ago   status.delivered",
        "    3h ago   status.annotating",
      ],
      at: statusAt,
    },
    { cmd: `inkloop review ${ID} --download ./review`, output: ["/Users/nicholas/review/summary.md"], at: reviewAt },
  ];

  const termDim = 1 - 0.88 * progress(frame, c1 - 2, 16);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ============ the terminal ============ */}
      <div style={{ position: "absolute", left: 0, top: 0, opacity: termDim }}>
        <Terminal steps={steps} width={TERM_W} height={TERM_H} size={26} charFrames={CF} at={c0} title="zsh: ~/notes" />
      </div>

      {/* ============ quiet side notes ============ */}
      <Notes
        opacity={1 - progress(frame, c1 - 2, 10)}
        notes={[
          { at: urlAt + 24, y: 0, title: "Profile by input", body: "markdown and .txt → review\nURLs, HTML and PDFs → read" },
          { at: statusAt + 34, y: 200, title: "status", body: "where it is, why it is stuck, and the event trail" },
          { at: reviewAt + 34, y: 380, title: "review --download", body: "summary.md, review.json, annotated.pdf, crops/" },
        ]}
      />

      {/* ============ line 1: the agent skill ============ */}
      <SkillPanel at={c1 + 4} />
    </SceneFrame>
  );
};

type Note = { at: number; y: number; title: string; body: string; mono?: string };

const Notes: React.FC<{ notes: Note[]; opacity: number }> = ({ notes, opacity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (opacity <= 0) return null;
  return (
    <div style={{ position: "absolute", left: NOTES_X, top: 0, width: NOTES_W, height: 720, opacity }}>
      {notes.map((n) => (
        <div
          key={n.title}
          style={{
            position: "absolute",
            left: 0,
            top: n.y,
            width: NOTES_W,
            boxSizing: "border-box",
            borderLeft: `4px solid ${colors.pen}`,
            paddingLeft: 20,
            ...appear(frame, fps, n.at, { distance: 12, from: "left" }),
          }}
        >
          <div style={{ fontFamily: fonts.serif, fontSize: 30, fontWeight: 700, color: colors.ink }}>{n.title}</div>
          <div style={{ fontFamily: fonts.serif, fontSize: type.small + 1, lineHeight: 1.3, color: colors.inkSoft, marginTop: 4, whiteSpace: "pre-line" }}>{n.body}</div>
          {n.mono && (
            <div style={{ fontFamily: fonts.mono, fontSize: 25, lineHeight: 1.3, color: colors.ink, marginTop: 8, whiteSpace: "pre" }}>{n.mono}</div>
          )}
        </div>
      ))}
    </div>
  );
};

/** The agent skill: same CLI, three rules. */
const SkillPanel: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < at - 2) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 260,
        top: 40,
        width: 1208,
        boxSizing: "border-box",
        borderRadius: 16,
        background: colors.card,
        border: `2.5px solid ${colors.ink}`,
        boxShadow: "0 2px 4px rgba(60,45,20,0.1), 0 24px 60px rgba(60,45,20,0.16)",
        padding: "34px 48px 40px",
        ...appear(frame, fps, at, { distance: 22 }),
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 20 }}>
        <Serif size={type.h2} weight={700}>
          For agents
        </Serif>
        <Mono size={32} color={colors.pen}>
          skill/inkloop
        </Mono>
      </div>
      <div style={{ fontFamily: fonts.serif, fontSize: type.label, color: colors.inkSoft, marginTop: 6, opacity: fadeIn(frame, at + 14) }}>
        the same CLI, plus three rules
      </div>
      <div style={{ marginTop: 30 }}>
        <Ledger
          size={type.body}
          gap={26}
          rows={[
            { text: "Write short: under about 10 tablet pages.", at: at + 26, state: "tick" },
            { text: "Send once, and record the item id.", at: at + 90, state: "tick" },
            {
              text: (
                <span>
                  Never wait or poll for the review. <span style={{ color: colors.red }}>It takes hours.</span>
                </span>
              ),
              detail: "end the turn; a later message picks the review up by id",
              at: at + 184,
              state: "tick",
            },
          ]}
        />
      </div>
    </div>
  );
};
