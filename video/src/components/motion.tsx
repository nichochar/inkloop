/**
 * Motion helpers. Everything is a pure function of the current frame, so
 * renders are deterministic. Never use CSS transitions, animations or timers.
 */
import React from "react";
import {
  Easing,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

/** Calm default easing: ease-out cubic-ish, no overshoot. */
export const ease = Easing.bezier(0.25, 0.1, 0.25, 1);
export const easeInOut = Easing.bezier(0.45, 0, 0.55, 1);

/** 0..1 progress of `frame` through [start, start + duration], eased and clamped. */
export const progress = (
  frame: number,
  start: number,
  duration: number,
  easing: (t: number) => number = ease,
): number =>
  interpolate(frame, [start, start + Math.max(1, duration)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing,
  });

/** Opacity 0 -> 1 starting at `start` over `duration` frames (default 15). */
export const fadeIn = (frame: number, start: number, duration = 15): number =>
  progress(frame, start, duration);

/** Opacity 1 -> 0 starting at `start` over `duration` frames (default 12). */
export const fadeOut = (frame: number, start: number, duration = 12): number =>
  1 - progress(frame, start, duration);

export type Direction = "up" | "down" | "left" | "right";

const offsetFor = (dir: Direction, d: number) => {
  switch (dir) {
    case "up":
      return [0, d];
    case "down":
      return [0, -d];
    case "left":
      return [d, 0];
    case "right":
      return [-d, 0];
  }
};

/**
 * Fade + short slide. Returns a style object.
 * `from: "up"` means the element moves upward into place (starts lower).
 */
export const slideIn = (
  frame: number,
  start: number,
  opts: { duration?: number; distance?: number; from?: Direction } = {},
): React.CSSProperties => {
  const { duration = 18, distance = 24, from = "up" } = opts;
  const p = progress(frame, start, duration);
  const [dx, dy] = offsetFor(from, distance * (1 - p));
  return { opacity: p, transform: `translate(${dx}px, ${dy}px)` };
};

/**
 * Spring-based appearance (critically damped: no bounce). Returns a style
 * object with opacity, a short slide and a hint of scale.
 */
export const appear = (
  frame: number,
  fps: number,
  start: number,
  opts: { distance?: number; from?: Direction; scale?: boolean } = {},
): React.CSSProperties => {
  const { distance = 20, from = "up", scale = false } = opts;
  const p = spring({
    frame: frame - start,
    fps,
    config: { damping: 200, mass: 0.9, stiffness: 90 },
  });
  const [dx, dy] = offsetFor(from, distance * (1 - p));
  const s = scale ? 0.96 + 0.04 * p : 1;
  return {
    opacity: Math.min(1, p * 1.15),
    transform: `translate(${dx}px, ${dy}px) scale(${s})`,
  };
};

/** Spring value 0..1 (no bounce) for custom use. */
export const springAt = (frame: number, fps: number, start: number): number =>
  spring({
    frame: frame - start,
    fps,
    config: { damping: 200, mass: 0.9, stiffness: 90 },
  });

/**
 * Wrapper that makes its children appear at frame `at` (spring, no bounce).
 * Optional `out` fades it out at that frame. `style` is merged on the wrapper div.
 *
 *   <Reveal at={30} from="left"><Chip>review</Chip></Reveal>
 */
export const Reveal: React.FC<{
  at: number;
  out?: number;
  from?: Direction;
  distance?: number;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ at, out, from = "up", distance = 20, style, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { from, distance });
  const o = out === undefined ? 1 : fadeOut(frame, out);
  return (
    <div
      style={{
        ...style,
        ...a,
        opacity: (a.opacity as number) * o,
      }}
    >
      {children}
    </div>
  );
};

/** Linear interpolation helpers for rects (zoom/pan). */
export type Rect = { x: number; y: number; w: number; h: number };
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const lerpRect = (a: Rect, b: Rect, t: number): Rect => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
  w: lerp(a.w, b.w, t),
  h: lerp(a.h, b.h, t),
});

/** Seconds -> frames at 30 fps (rounded). */
export const sec = (s: number, fps = 30) => Math.round(s * fps);
