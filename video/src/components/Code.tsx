/**
 * Monospace primitives: CodeBlock (static source, line numbers, highlights)
 * and Terminal (commands typed one at a time, output after each).
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { colors, fonts, radius, type } from "../theme";
import { appear, fadeIn, progress } from "./motion";

/**
 * Code card. `highlight` lines (1-based, in the displayed numbering) get a
 * pen-blue wash from frame `highlightAt`. Lines appear together at `at`,
 * or one by one if `stagger` (frames per line) is set.
 *
 *   <CodeBlock title="review-plan.md" startLine={13} lines={["1. Keep a…", "2. A path…"]}
 *     highlight={[14]} highlightAt={60} at={10} />
 */
export const CodeBlock: React.FC<{
  lines: string[];
  title?: React.ReactNode;
  startLine?: number;
  lineNumbers?: boolean;
  highlight?: number[];
  highlightAt?: number;
  at?: number;
  stagger?: number;
  size?: number;
  width?: number;
  style?: React.CSSProperties;
}> = ({ lines, title, startLine = 1, lineNumbers = true, highlight = [], highlightAt = 0, at = 0, stagger, size = 28, width, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 18 });
  const hp = progress(frame, highlightAt, 14);
  const numW = String(startLine + lines.length - 1).length;
  return (
    <div
      style={{
        width,
        boxSizing: "border-box",
        borderRadius: radius.card,
        background: colors.card,
        border: `2px solid ${colors.rule}`,
        boxShadow: "0 1px 2px rgba(60,45,20,0.08), 0 12px 32px rgba(60,45,20,0.08)",
        overflow: "hidden",
        ...a,
        ...style,
      }}
    >
      {title && (
        <div
          style={{
            fontFamily: fonts.mono,
            fontSize: type.small,
            color: colors.inkSoft,
            padding: "14px 24px",
            borderBottom: `2px solid ${colors.rule}`,
            background: colors.paperDeep,
          }}
        >
          {title}
        </div>
      )}
      <div style={{ padding: "18px 0" }}>
        {lines.map((l, i) => {
          const n = startLine + i;
          const hl = highlight.includes(n);
          const lo = stagger ? fadeIn(frame, at + i * stagger, 10) : 1;
          return (
            <div
              key={i}
              style={{
                display: "flex",
                fontFamily: fonts.mono,
                fontSize: size,
                lineHeight: 1.55,
                padding: "0 24px",
                whiteSpace: "pre",
                opacity: lo,
                background: hl ? `rgba(31, 79, 193, ${0.12 * hp})` : "transparent",
                boxShadow: hl && hp > 0 ? `inset 5px 0 0 rgba(31,79,193,${hp})` : "none",
              }}
            >
              {lineNumbers && (
                <span style={{ color: hl && hp > 0.5 ? colors.pen : colors.inkFaint, width: `${numW + 1.5}ch`, flex: "none", textAlign: "right", paddingRight: "1.2ch" }}>
                  {n}
                </span>
              )}
              <span style={{ color: colors.ink }}>{l}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export type TerminalStep = {
  /** Command typed after the prompt (without "$ "). */
  cmd: string;
  /** Output lines shown after the command finishes typing. */
  output?: string[];
  /** Frame typing starts. */
  at: number;
  /** Optional dim comment shown after the command once typed. */
  comment?: string;
};

/**
 * Terminal window. Each step types its command (~1.6 frames per char), then
 * shows its output. Earlier steps stay on screen.
 *
 *   <Terminal width={1100} steps={[{ cmd: "inkloop send plan.md --kind plan", at: 20,
 *     output: ["itm_3f9c2a1b7e0d4c5a6b7c  ae0a8a  received"] }]} />
 */
export const Terminal: React.FC<{
  steps: TerminalStep[];
  width?: number;
  height?: number;
  title?: string;
  size?: number;
  charFrames?: number;
  at?: number;
  style?: React.CSSProperties;
}> = ({ steps, width = 1200, height, title = "zsh", size = 28, charFrames = 1.6, at = 0, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 18 });
  return (
    <div
      style={{
        width,
        height,
        boxSizing: "border-box",
        borderRadius: radius.card,
        background: "#22211F",
        boxShadow: "0 2px 4px rgba(40,30,10,0.2), 0 18px 40px rgba(40,30,10,0.18)",
        overflow: "hidden",
        ...a,
        ...style,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 20px", background: "#2E2D2A" }}>
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ width: 14, height: 14, borderRadius: 7, background: "#57544E" }} />
        ))}
        <div style={{ flex: 1, textAlign: "center", fontFamily: fonts.mono, fontSize: 22, color: "#A8A396", marginRight: 62 }}>{title}</div>
      </div>
      <div style={{ padding: "22px 28px", fontFamily: fonts.mono, fontSize: size, lineHeight: 1.5 }}>
        {steps.map((s, i) => {
          if (frame < s.at) return null;
          const typed = Math.floor((frame - s.at) / charFrames);
          const shown = s.cmd.slice(0, typed);
          const doneTyping = typed >= s.cmd.length;
          const doneAt = s.at + Math.ceil(s.cmd.length * charFrames);
          const isLast = !steps.slice(i + 1).some((t) => t.at <= frame);
          const cursorOn = isLast && Math.floor(frame / 15) % 2 === 0;
          return (
            <div key={i} style={{ marginBottom: 6 }}>
              <div style={{ whiteSpace: "pre-wrap", color: "#F1EDE4" }}>
                <span style={{ color: "#8FB0F5" }}>$ </span>
                {shown}
                {doneTyping && s.comment && (
                  <span style={{ color: "#8C877C", opacity: fadeIn(frame, doneAt + 4, 10) }}>{"   # " + s.comment}</span>
                )}
                {!doneTyping || (isLast && !(s.output && s.output.length)) ? (
                  <span style={{ display: "inline-block", width: "0.6em", height: "1.1em", verticalAlign: "-0.18em", background: cursorOn ? "#F1EDE4" : "transparent" }} />
                ) : null}
              </div>
              {doneTyping &&
                (s.output ?? []).map((o, j) => (
                  <div key={j} style={{ whiteSpace: "pre-wrap", color: "#CFC9BC", opacity: fadeIn(frame, doneAt + 8 + j * 4, 6) }}>
                    {o}
                  </div>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
};
