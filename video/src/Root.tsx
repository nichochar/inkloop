import React from "react";
import { Composition, Series } from "remotion";
import { VIDEO } from "./theme";
import * as short from "./scenes";
import * as long from "./scenes-long";
import { TimelineContext } from "./components/Timeline";

type Cut = { scenes: short.SceneEntry[]; sceneOffsets: number[]; totalDuration: number };

/** A full cut: every scene back to back. */
const Full: React.FC<{ cut: Cut }> = ({ cut }) => (
  <Series>
    {cut.scenes.map((s, i) => (
      <Series.Sequence key={s.id} durationInFrames={s.durationInFrames} name={`${s.chapter} ${s.title}`}>
        <TimelineContext.Provider value={{ offset: cut.sceneOffsets[i], total: cut.totalDuration, boundaries: cut.sceneOffsets }}>
          <s.Component />
        </TimelineContext.Provider>
      </Series.Sequence>
    ))}
  </Series>
);

/** The ~7 minute cut (src/scenes, narration in src/narration.ts). */
export const Explainer: React.FC = () => <Full cut={short} />;
/** The original long cut (src/scenes-long), with voiceover. */
export const ExplainerLong: React.FC = () => <Full cut={long} />;

/** One scene on its own, with the progress bar as it would be in its full video. */
const makePreview = (cut: Cut): React.FC<{ index: number }> => ({ index }) => {
  const s = cut.scenes[index];
  return (
    <TimelineContext.Provider value={{ offset: cut.sceneOffsets[index], total: cut.totalDuration, boundaries: cut.sceneOffsets }}>
      <s.Component />
    </TimelineContext.Provider>
  );
};
const ShortPreview = makePreview(short);
const LongPreview = makePreview(long);

const size = { fps: VIDEO.fps, width: VIDEO.width, height: VIDEO.height };

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Explainer" component={Explainer} durationInFrames={short.totalDuration} {...size} />
    <Composition id="ExplainerLong" component={ExplainerLong} durationInFrames={long.totalDuration} {...size} />
    {short.scenes.map((s, i) => (
      <Composition key={s.id} id={s.id} component={ShortPreview} defaultProps={{ index: i }} durationInFrames={s.durationInFrames} {...size} />
    ))}
    {long.scenes.map((s, i) => (
      <Composition key={`L${s.id}`} id={`L${s.id.slice(1)}`} component={LongPreview} defaultProps={{ index: i }} durationInFrames={s.durationInFrames} {...size} />
    ))}
  </>
);
