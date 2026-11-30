/**
 * Real page footage, optionally inside a Supernote Manta-like device frame.
 *
 * Children are positioned in the PAGE's own pixel coordinate system
 * (1920 x 2560, same as the PNGs and the px rects in STORYBOARD.md /
 * src/pageGeometry.ts), whatever the display size or zoom. So
 *
 *   <TabletPage page={1} width={560} device>
 *     <PenCircle {...P1.default90} at={40} width={10} />
 *   </TabletPage>
 *
 * lands the circle on "(default 90 s)" at any size. `view` zooms/pans to a
 * rect of the page (in page px); animate it with lerpRect().
 *
 * TabletPage is a normal block element of size `width` x `height` (plus the
 * bezel when `device`); position it with a wrapper or `style`.
 */
import React from "react";
import { Img, staticFile } from "remotion";
import { colors } from "../theme";
import { PAGE } from "../pageGeometry";
import type { Rect } from "./motion";

export const FULL_PAGE: Rect = { x: 0, y: 0, w: PAGE.w, h: PAGE.h };

export const TabletPage: React.FC<{
  /** 1, 2 or 3 for page{n}.png. Ignored if `src` is set. */
  page?: 1 | 2 | 3;
  /** Asset path under public/, e.g. "assets/overview-p1.png". */
  src?: string;
  /** Display width of the screen area in px. */
  width: number;
  /** Display height (default width * 4/3, the page's aspect). */
  height?: number;
  /** Rect of the page (page px) to show; default the full page. */
  view?: Rect;
  /** Wrap in the Tablet device frame. */
  device?: boolean;
  /** Subtle e-ink paper tint over the page image (default true). */
  tint?: boolean;
  /** Draw a paper-sheet shadow when not inside a device (default true). */
  sheet?: boolean;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ page = 1, src, width, height, view = FULL_PAGE, device, tint = true, sheet = true, style, children }) => {
  const h = height ?? Math.round((width * 4) / 3);
  const s = Math.min(width / view.w, h / view.h);
  const tx = width / 2 - (view.x + view.w / 2) * s;
  const ty = h / 2 - (view.y + view.h / 2) * s;
  const file = src ?? `assets/page${page}.png`;

  const screen = (
    <div
      style={{
        position: "relative",
        width,
        height: h,
        overflow: "hidden",
        background: "#fff",
        ...(device
          ? {}
          : sheet
            ? { boxShadow: "0 1px 2px rgba(60,45,20,0.18), 0 10px 30px rgba(60,45,20,0.12)" }
            : {}),
        ...(device ? {} : style),
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: PAGE.w,
          height: PAGE.h,
          transformOrigin: "0 0",
          transform: `translate(${tx}px, ${ty}px) scale(${s})`,
        }}
      >
        <Img src={staticFile(file)} style={{ position: "absolute", left: 0, top: 0, width: PAGE.w, height: PAGE.h }} />
        {tint && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: device ? colors.screen : "#F8F6F0",
              mixBlendMode: "multiply",
            }}
          />
        )}
        {children}
      </div>
    </div>
  );

  return device ? (
    <Tablet width={width} height={h} style={style}>
      {screen}
    </Tablet>
  ) : (
    screen
  );
};

/**
 * Supernote Manta-like device: a portrait e-ink slab with a thin dark-grey
 * bezel, rounded corners and a matte screen. `width`/`height` are the SCREEN
 * size; the bezel adds ~5% on each side.
 *
 *   <Tablet width={540} height={720}>{screen content}</Tablet>
 */
export const Tablet: React.FC<{
  width: number;
  height: number;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ width, height, style, children }) => {
  const bezel = Math.round(width * 0.05);
  const chin = Math.round(bezel * 1.0);
  return (
    <div
      style={{
        position: "relative",
        width: width + bezel * 2,
        height: height + bezel + chin,
        borderRadius: bezel * 0.9,
        background: colors.bezel,
        boxShadow:
          "inset 0 0 0 1.5px rgba(255,255,255,0.07), 0 2px 4px rgba(40,30,10,0.25), 0 24px 50px rgba(40,30,10,0.22)",
        ...style,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: bezel,
          top: bezel,
          width,
          height,
          borderRadius: Math.max(2, bezel * 0.12),
          overflow: "hidden",
          boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.35)",
        }}
      >
        {children}
      </div>
    </div>
  );
};

/** Outer size of a <TabletPage device> for a given screen width. */
export const tabletOuterSize = (screenWidth: number, screenHeight?: number) => {
  const h = screenHeight ?? Math.round((screenWidth * 4) / 3);
  const bezel = Math.round(screenWidth * 0.05);
  return { width: screenWidth + bezel * 2, height: h + bezel * 2 };
};
