/**
 * Captions are the narration (the video is silent). A scene declares its
 * captions once with `buildCaptions`; that gives both the timed captions and
 * the scene's duration, so durations are always derived from the script.
 *
 *   export const C = buildCaptions([
 *     "Agents write a lot for you: plans, PR explanations, questionnaires.",
 *     { text: "inkloop puts that on your Supernote Manta…", seconds: 6 },
 *     { pause: 2 },               // silent beat, visuals only
 *   ]);
 *   export const durationInFrames = C.durationInFrames;
 *   // in the component: <SceneFrame captions={C.captions}> … C.cue(1) …
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { colors, fonts, layout, type, VIDEO } from "../theme";
import { progress } from "./motion";
import { captionKey } from "../voice";
import durations from "../narration.durations.json";

const AUDIO = durations as Record<string, { seconds: number; file: string }>;
/** Silence after a spoken line before the next thing happens. */
const AFTER_SPEECH = 0.25;

export type CaptionSpec =
  | string
  | {
      text: string;
      /** Override the on-screen time in seconds (default: from word count). */
      seconds?: number;
      /** Extra seconds added to the computed time (for visual build-ups). */
      hold?: number;
    }
  | { pause: number };

export type TimedCaption = { text: string; from: number; to: number };
export type TimedAudio = { src: string; from: number; durationInFrames: number };

export type CaptionTrack = {
  captions: TimedCaption[];
  /** What is shown on screen: `captions`, with long spoken lines split into two-line pieces. */
  subtitles: TimedCaption[];
  /** Voiceover clips (one per caption that has audio in narration.durations.json). */
  audio: TimedAudio[];
  durationInFrames: number;
  /** Start frame of caption i (index into the non-pause captions). */
  cue: (i: number) => number;
  /** End frame of caption i. */
  end: (i: number) => number;
};

/** Reading time: 2.5 words per second plus a beat, minimum 3.5 s. */
export const readingSeconds = (text: string) => {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(3.5, words / 2.5 + 1.0);
};

/**
 * Lay captions out back to back. Lead-in before the first caption, a short gap
 * between captions, lead-out after the last.
 */
export const buildCaptions = (
  specs: CaptionSpec[],
  opts: { leadIn?: number; leadOut?: number; gap?: number; fps?: number } = {},
): CaptionTrack => {
  const { leadIn = 0.8, leadOut = 1.2, gap = 0.3, fps = VIDEO.fps } = opts;
  let t = leadIn;
  const captions: TimedCaption[] = [];
  const subtitles: TimedCaption[] = [];
  const audio: TimedAudio[] = [];
  specs.forEach((s, i) => {
    if (typeof s !== "string" && "pause" in s) {
      t += s.pause;
      return;
    }
    const text = typeof s === "string" ? s : s.text;
    const voice = AUDIO[captionKey(text)];
    const hold = typeof s === "string" ? 0 : (s.hold ?? 0);
    // A spoken caption lasts as long as its audio (plus any hold for visuals).
    const secs = voice
      ? voice.seconds + AFTER_SPEECH + hold
      : typeof s === "string"
        ? readingSeconds(s)
        : (s.seconds ?? readingSeconds(text)) + hold;
    const from = Math.round(t * fps);
    const to = Math.round((t + secs) * fps);
    captions.push({ text, from, to });
    if (voice) {
      audio.push({ src: `audio/${voice.file}`, from, durationInFrames: Math.ceil(voice.seconds * fps) + 2 });
      const speechEnd = Math.round((t + voice.seconds + AFTER_SPEECH) * fps);
      subtitles.push(...splitSubtitle(text, from, speechEnd));
      // During a hold the last piece stays up.
      subtitles[subtitles.length - 1].to = to;
    } else {
      subtitles.push({ text, from, to });
    }
    t += secs;
    if (i < specs.length - 1) t += gap;
  });
  t += leadOut;
  const durationInFrames = Math.round(t * fps);
  return {
    captions,
    subtitles,
    audio,
    durationInFrames,
    cue: (i) => captions[Math.min(i, captions.length - 1)].from,
    end: (i) => captions[Math.min(i, captions.length - 1)].to,
  };
};

const MAX_SUBTITLE_WORDS = 22;
const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** Break `text` at the separator match nearest its middle, if any. */
const breakNear = (text: string, sep: RegExp): [string, string] | null => {
  let best = -1;
  for (const m of text.matchAll(sep)) {
    const at = (m.index ?? 0) + m[0].length;
    if (at < 12 || at > text.length - 12) continue;
    if (best < 0 || Math.abs(at - text.length / 2) < Math.abs(best - text.length / 2)) best = at;
  }
  return best < 0 ? null : [text.slice(0, best).trim(), text.slice(best).trim()];
};

const splitText = (text: string): string[] => {
  if (wordCount(text) <= MAX_SUBTITLE_WORDS) return [text];
  const parts = breakNear(text, /[.?!]\s+/g) ?? breakNear(text, /[:;]\s+/g) ?? breakNear(text, /,\s+/g) ?? breakNear(text, /\s+/g);
  return parts ? parts.flatMap(splitText) : [text];
};

/** Split a long spoken line into pieces that fit two lines, timed by their share of the characters. */
export const splitSubtitle = (text: string, from: number, to: number): TimedCaption[] => {
  const pieces = splitText(text);
  const total = pieces.reduce((n, p) => n + p.length, 0);
  let at = from;
  let acc = 0;
  return pieces.map((p, i) => {
    acc += p.length;
    const end = i === pieces.length - 1 ? to : Math.round(from + ((to - from) * acc) / total);
    const c = { text: p, from: at, to: end };
    at = end;
    return c;
  });
};

/**
 * Renders the active caption in the caption band. Fades and rises in calmly,
 * fades out at its end. Max two lines at 42px.
 */
export const Captions: React.FC<{ captions: TimedCaption[] }> = ({ captions }) => {
  const frame = useCurrentFrame();
  const active = captions.find((c) => frame >= c.from && frame < c.to);
  if (!active || !active.text) return null;
  const pin = progress(frame, active.from, 12);
  const pout = progress(frame, active.to - 9, 9);
  const opacity = pin * (1 - pout);
  const dy = (1 - pin) * 14;
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: layout.captionTop,
        height: layout.captionBottom - layout.captionTop,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          maxWidth: layout.captionMaxWidth,
          fontFamily: fonts.serif,
          fontSize: type.caption,
          fontWeight: 400,
          lineHeight: 1.32,
          color: colors.ink,
          textAlign: "center",
          textWrap: "balance",
          opacity,
          transform: `translateY(${dy}px)`,
        }}
      >
        {active.text}
      </div>
    </div>
  );
};
