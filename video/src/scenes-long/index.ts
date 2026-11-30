/**
 * Scene registry: the ordered list of chapters. Each scene module exports
 * `meta`, `durationInFrames` and `Scene`; durations live in the scene files,
 * so nobody needs to edit this file to retime a chapter.
 */
import type React from "react";
import * as S00 from "./S00Title";
import * as S01 from "./S01Idea";
import * as S02 from "./S02Profiles";
import * as S03 from "./S03Pipeline";
import * as S04 from "./S04Sources";
import * as S05 from "./S05Typesetting";
import * as S06 from "./S06Decisions";
import * as S07 from "./S07Delivery";
import * as S08 from "./S08Done";
import * as S09 from "./S09Geometry";
import * as S10 from "./S10Models";
import * as S11 from "./S11Output";
import * as S12 from "./S12Sinks";
import * as S13 from "./S13Architecture";
import * as S14 from "./S14Reliability";
import * as S15 from "./S15Cli";
import * as S16 from "./S16PrFlow";
import * as S17 from "./S17Reading";
import * as S18 from "./S18HowBuilt";
import * as S19 from "./S19Verified";
import * as S20 from "./S20NextSteps";
import * as S21 from "./S21End";

export type SceneEntry = {
  id: string;
  chapter: string;
  title: string;
  Component: React.FC;
  durationInFrames: number;
};

type SceneModule = {
  meta: { id: string; chapter: string; title: string };
  durationInFrames: number;
  Scene: React.FC;
};

const mods: SceneModule[] = [
  S00, S01, S02, S03, S04, S05, S06, S07, S08, S09, S10,
  S11, S12, S13, S14, S15, S16, S17, S18, S19, S20, S21,
];

export const scenes: SceneEntry[] = mods.map((m) => ({
  ...m.meta,
  Component: m.Scene,
  durationInFrames: m.durationInFrames,
}));

/** Start frame of each scene in the full video. */
export const sceneOffsets: number[] = scenes.reduce<number[]>(
  (acc, s, i) => [...acc, i === 0 ? 0 : acc[i - 1] + scenes[i - 1].durationInFrames],
  [],
);

export const totalDuration = scenes.reduce((n, s) => n + s.durationInFrames, 0);
