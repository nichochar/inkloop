/**
 * Chapter 00 · Title. A pen stroke draws the "oo" of inkloop as one loop,
 * the subtitle types in, then the small line.
 */
import React from "react";
import { useCurrentFrame } from "remotion";
import { SceneFrame, buildCaptions, smoothPath, fadeIn, slideIn, progress } from "../components";
import { colors, fonts } from "../theme";

export const meta = { id: "S00", chapter: "00", title: "inkloop" };

/** No captions: an 8 s visual-only title. */
export const C = buildCaptions([{ pause: 8 }], { leadIn: 0, leadOut: 0 });
export const durationInFrames = C.durationInFrames;

const SIZE = 210; // title font size
const SUBTITLE = "Read anything with a pen. Get the ink back as something useful.";

/**
 * The "oo" as one closed pen loop (a figure-eight): each lobe is an o.
 * Coordinates: baseline at y = 0.
 */
const loopPath = (() => {
  const xh = SIZE * 0.5; // approx x-height of Literata
  const ax = SIZE * 0.56; // half width of the whole loop
  const ay = xh * 1.52; // lemniscate y scale -> lobe height ~ x-height
  const cx = ax + 8;
  const cy = -xh / 2;
  const pts: [number, number][] = [];
  const n = 90;
  const t0 = Math.PI; // start at the left extreme of the left lobe
  const sweep = Math.PI * 2 + 0.22; // a touch of overshoot, like a real pen
  for (let i = 0; i <= n; i++) {
    const t = t0 - sweep * (i / n);
    const den = 1 + Math.sin(t) ** 2;
    const drift = 1 + 0.03 * (i / n);
    pts.push([cx + (ax * Math.cos(t) * drift) / den, cy + (ay * Math.sin(t) * Math.cos(t) * drift) / den]);
  }
  return { d: smoothPath(pts), width: cx * 2 };
})();

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const typed = Math.max(0, Math.floor((frame - 78) / 1.1));
  const subtitle = SUBTITLE.slice(0, typed);
  const ruleP = progress(frame, 60, 30);
  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C} fullBleed hideLabel>
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          paddingBottom: 60,
        }}
      >
        {/* wordmark */}
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            fontFamily: fonts.serif,
            fontWeight: 600,
            fontSize: SIZE,
            lineHeight: 1,
            color: colors.ink,
            letterSpacing: "-0.01em",
          }}
        >
          <span style={{ opacity: fadeIn(frame, 4, 18) }}>inkl</span>
          <svg width={loopPath.width} height={SIZE * 0.6} viewBox={`0 ${-SIZE * 0.6} ${loopPath.width} ${SIZE * 0.6}`} style={{ overflow: "visible", margin: "0 6px 0 16px" }}>
            <LoopStroke />
          </svg>
          <span style={{ opacity: fadeIn(frame, 58, 14) }}>p</span>
        </div>

        {/* rule, like the title rule on the typeset pages */}
        <div style={{ width: 980, height: 3, marginTop: 64, background: colors.ink, transform: `scaleX(${ruleP})`, transformOrigin: "left center", opacity: 0.85 }} />

        {/* subtitle types in */}
        <div
          style={{
            marginTop: 40,
            height: 60,
            fontFamily: fonts.serif,
            fontSize: 46,
            color: colors.ink,
            whiteSpace: "pre",
          }}
        >
          {subtitle}
          <span style={{ opacity: typed > 0 && typed < SUBTITLE.length + 20 && Math.floor(frame / 12) % 2 === 0 ? 1 : 0, color: colors.pen }}>|</span>
        </div>

        <div
          style={{
            marginTop: 34,
            fontFamily: fonts.mono,
            fontSize: 26,
            color: colors.inkSoft,
            ...slideIn(frame, 160, { distance: 12 }),
          }}
        >
          A guided tour of what the agents built · 29 Nov 2026
        </div>
      </div>
    </SceneFrame>
  );
};

/** The loop, drawn with dash offset inside the wordmark's svg. */
const LoopStroke: React.FC = () => {
  const frame = useCurrentFrame();
  const p = progress(frame, 16, 44, (t) => t * t * (3 - 2 * t));
  const len = 2000;
  return (
    <path
      d={loopPath.d}
      fill="none"
      stroke={colors.pen}
      strokeWidth={SIZE * 0.085}
      strokeLinecap="round"
      strokeLinejoin="round"
      pathLength={len}
      strokeDasharray={`${len} ${len}`}
      strokeDashoffset={len * (1 - p)}
    />
  );
};
