/**
 * Chapter 15 · Using it: the CLI. Two terminal screens (sending; then
 * list / status / done / review) with side notes, then the agent skill's
 * three rules.
 *
 * Output formats from apps/cli/src/commands/{send,items,review}.ts; profile
 * defaults, idempotency, exit codes and token scopes from apps/cli/README.md;
 * rules from skill/inkloop/SKILL.md. Ids other than the running example's
 * are illustrative.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Ledger, Terminal, appear, fadeIn, progress } from "../components";
import type { TerminalStep } from "../components";
import { colors, fonts, type } from "../theme";
import { Mono, Serif } from "./parts/ch10to15/common";

export const meta = { id: "S15", chapter: "15", title: "Using it: the CLI" };

export const C = buildCaptions([
  { text: "Day to day you use the inkloop CLI. send takes a file, stdin, or a URL.", hold: 10 },
  { text: "status explains where an item is and why. review downloads the bundle.", hold: 10.4 },
  { text: "Agents use the same CLI through a skill. Its main rule: send, record the id, and stop. Reviews take hours, so never wait.", hold: 5 },
]);
export const durationInFrames = C.durationInFrames;

const TERM_W = 1220;
const TERM_H = 720;
const NOTES_X = 1262;
const NOTES_W = 1728 - NOTES_X;
const CF = 1.1; // frames per typed character

/** Typing duration of a command (frames). */
const typed = (cmd: string) => Math.ceil(cmd.length * CF);

const ID = "itm_3f9c2a1b7e0d4c5a6b7c";

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2] = [0, 1, 2].map(C.cue);

  // ---- screen 1: sending ----
  const s1: TerminalStep[] = [];
  let t = c0 + 10;
  const push1 = (cmd: string, output: string[] | undefined, gap: number) => {
    s1.push({ cmd, output, at: t });
    t += typed(cmd) + gap;
  };
  push1("inkloop login --url https://inkloop.nicholascharriere.com", undefined, 26);
  const sendAt = t;
  push1("inkloop send plan.md --kind plan", [`${ID}  ae0a8a  received`], 50);
  const againAt = t;
  push1("inkloop send plan.md --kind plan", [`${ID}  ae0a8a  received  (already sent: same content and options)`], 56);
  const stdinAt = t;
  push1("cat questions.md | inkloop send - --kind questionnaire", ["itm_7d02e9b4c1a85f36d2e0  b91f4c  received"], 40);
  push1("inkloop send https://example.com/essay", ["itm_5e8b0a7d3c2f14e6a9b1  d07e2a  received"], 0);

  // ---- screen 2: following up ----
  const s2: TerminalStep[] = [];
  t = c1 + 10;
  const push2 = (cmd: string, output: string[], gap: number) => {
    s2.push({ cmd, output, at: t });
    t += typed(cmd) + gap;
  };
  push2(
    "inkloop list --status delivered",
    ["ID                        STATUS     PROFILE  AGE  TITLE", "itm_5e8b0a7d3c2f14e6a9b1  delivered  read     2h   essay"],
    44,
  );
  const statusAt = t;
  push2(
    `inkloop status ${ID}`,
    [
      ID,
      "  status  annotating for 3h: ink seen, but no Done yet: tick a",
      "          Done box on any page (or run inkloop done)",
      "  events",
      "    5h ago   status.delivered",
      "    3h ago   status.annotating",
    ],
    70,
  );
  push2(`inkloop done ${ID}`, [`${ID}  done (pending); the review is being built, usually within minutes`], 50);
  const reviewAt = t;
  push2(`inkloop review ${ID} --download ./review`, ["/Users/nicholas/review/summary.md"], 0);

  const screen1O = 1 - progress(frame, c1 - 4, 12);
  const screen2O = fadeIn(frame, c1 + 2, 12);
  const termDim = 1 - 0.88 * progress(frame, c2 + 4, 18);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ============ terminals ============ */}
      <div style={{ position: "absolute", left: 0, top: 0, opacity: termDim }}>
        {screen1O > 0 && (
          <div style={{ position: "absolute", left: 0, top: 0, opacity: screen1O }}>
            <Terminal steps={s1} width={TERM_W} height={TERM_H} size={26} charFrames={CF} at={c0} title="zsh: ~/notes" />
          </div>
        )}
        {screen2O > 0 && (
          <div style={{ position: "absolute", left: 0, top: 0, opacity: screen2O }}>
            <Terminal steps={s2} width={TERM_W} height={TERM_H} size={26} charFrames={CF} at={-100} title="zsh: ~/notes" />
          </div>
        )}
      </div>

      {/* ============ side notes, screen 1 ============ */}
      <Notes
        opacity={screen1O * (1 - progress(frame, c2, 10))}
        notes={[
          { at: sendAt + 30, y: 0, title: "Profile by input", body: "markdown and .txt → review\nURLs, HTML and PDFs → read" },
          { at: againAt + 40, y: 200, title: "Safe to retry", body: "the same send twice returns the first item: “already sent”" },
          { at: stdinAt + 30, y: 400, title: "Three inputs", body: "a file, stdin (-), or a URL; for a URL the hub fetches the page" },
        ]}
      />

      {/* ============ side notes, screen 2 ============ */}
      <Notes
        opacity={screen2O * (1 - progress(frame, c2, 10))}
        notes={[
          { at: statusAt + 50, y: 0, title: "status", body: "where it is, why it is stuck, and the event trail" },
          { at: reviewAt + 30, y: 160, title: "review --download", body: "summary.md, review.json, annotated.pdf, crops/" },
          { at: reviewAt + 70, y: 320, title: "exit code 3", body: "no review yet: come back later, do not poll" },
          {
            at: reviewAt + 120,
            y: 474,
            title: "tokens",
            body: "scoped submit · read · device · admin; stored hashed, revocable",
            mono: "inkloop token create\n  --name laptop\n  --scopes submit,read",
          },
        ]}
      />

      {/* ============ caption 2: the agent skill ============ */}
      <SkillPanel at={c2 + 10} />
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
            { text: "Write short: under about 10 tablet pages.", at: at + 30, state: "tick" },
            { text: "Send once, and record the item id.", at: at + 60, state: "tick" },
            {
              text: (
                <span>
                  Never wait or poll for the review. <span style={{ color: colors.red }}>It takes hours.</span>
                </span>
              ),
              detail: "end the turn; a later message picks the review up by id",
              at: at + 90,
              state: "tick",
            },
          ]}
        />
      </div>
    </div>
  );
};
