/**
 * SceneFrame: the persistent chrome every scene renders inside.
 *
 * - paper background
 * - chapter label top-left ("03 · The pipeline")
 * - optional "you are here" pipeline strip top-right (`stage`)
 * - content box: children are positioned inside a relative box of
 *   CONTENT size (1728 x ~720 px), see `contentBox()` in theme.ts.
 *   Pass `fullBleed` to get the whole 1920x1080 frame instead.
 * - captions in the caption band (from `track`)
 * - thin global progress bar along the bottom edge
 * - a short fade in at the start and out at the end of the scene
 *
 *   <SceneFrame chapter="05" title="Typesetting" stage="typeset" track={C}>
 *     …absolutely positioned content in content-box px…
 *   </SceneFrame>
 */
import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import { colors, contentBox, fonts, layout, type, VIDEO } from "../theme";
import type { StageId } from "../pipeline";
import { CaptionTrack, Captions } from "./Captions";
import { PipelineStrip } from "./PipelineStrip";
import { useTimeline } from "./Timeline";
import { progress } from "./motion";

export const SceneFrame: React.FC<{
  chapter: string;
  title: string;
  track: CaptionTrack;
  /** Highlight this stage in the "you are here" strip (chapters 04 to 12). */
  stage?: StageId;
  /** Children get the full frame instead of the content box. */
  fullBleed?: boolean;
  /** Hide the chapter label (title card). */
  hideLabel?: boolean;
  children?: React.ReactNode;
}> = ({ chapter, title, track, stage, fullBleed, hideLabel, children }) => {
  const frame = useCurrentFrame();
  const dur = track.durationInFrames;
  const fadeInP = progress(frame, 0, 12);
  const fadeOutP = 1 - progress(frame, dur - 10, 10);
  const contentOpacity = fadeInP * fadeOutP;
  const box = contentBox(Boolean(stage));

  return (
    <AbsoluteFill style={{ background: colors.paper, overflow: "hidden" }}>
      <PaperTexture />
      {track.audio.map((a) => (
        <Sequence key={a.src} from={a.from} durationInFrames={a.durationInFrames} layout="none">
          <Audio src={staticFile(a.src)} />
        </Sequence>
      ))}

      {/* content */}
      <div
        style={
          fullBleed
            ? { position: "absolute", inset: 0, opacity: contentOpacity }
            : {
                position: "absolute",
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height,
                opacity: contentOpacity,
              }
        }
      >
        {children}
      </div>

      {/* chrome */}
      {!hideLabel && (
        <div
          style={{
            position: "absolute",
            left: layout.marginX,
            top: layout.chapterLabelTop,
            display: "flex",
            alignItems: "baseline",
            gap: 14,
            fontSize: type.chapter,
            lineHeight: 1,
            opacity: fadeInP,
          }}
        >
          <span style={{ fontFamily: fonts.mono, fontWeight: 700, color: colors.red }}>{chapter}</span>
          <span style={{ fontFamily: fonts.serif, color: colors.inkFaint }}>·</span>
          <span style={{ fontFamily: fonts.serif, fontWeight: 500, color: colors.inkSoft }}>{title}</span>
        </div>
      )}
      {stage && (
        <div
          style={{
            position: "absolute",
            right: layout.marginX - 12,
            top: layout.stripTop - 2,
            opacity: fadeInP,
          }}
        >
          <PipelineStrip active={stage} />
        </div>
      )}

      <Captions captions={track.subtitles} />
      <ProgressBar sceneDuration={dur} />
    </AbsoluteFill>
  );
};

/** Barely-there paper grain and vignette (static, cheap). */
const PaperTexture: React.FC = () => (
  <AbsoluteFill
    style={{
      background:
        "radial-gradient(ellipse at 50% 40%, rgba(255,255,255,0.35) 0%, rgba(255,255,255,0) 60%), radial-gradient(ellipse at 50% 50%, rgba(0,0,0,0) 65%, rgba(90,70,40,0.07) 100%)",
    }}
  />
);

const ProgressBar: React.FC<{ sceneDuration: number }> = ({ sceneDuration }) => {
  const frame = useCurrentFrame();
  const tl = useTimeline();
  const offset = tl?.offset ?? 0;
  const total = tl?.total ?? sceneDuration;
  const p = Math.min(1, Math.max(0, (offset + frame) / total));
  const h = layout.progressHeight;
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: h, background: "rgba(29,28,26,0.08)" }}>
      <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${p * 100}%`, background: colors.inkSoft }} />
      {(tl?.boundaries ?? []).slice(1).map((b) => (
        <div
          key={b}
          style={{
            position: "absolute",
            left: (b / total) * VIDEO.width - 1,
            top: 0,
            width: 2,
            height: h,
            background: colors.paper,
          }}
        />
      ))}
    </div>
  );
};
