/**
 * Compact "you are here" strip of the 7-stage chain. Rendered by SceneFrame
 * (top right) when a scene passes `stage`, but usable standalone too.
 *
 *   <PipelineStrip active="typeset" />
 */
import React from "react";
import { colors, fonts } from "../theme";
import { STAGES, StageId, stageIndex } from "../pipeline";

export const PipelineStrip: React.FC<{
  active: StageId;
  /** Font size of stage labels (default 26). */
  size?: number;
  style?: React.CSSProperties;
}> = ({ active, size = 26, style }) => {
  const ai = stageIndex(active);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 0, ...style }}>
      {STAGES.map((s, i) => {
        const isActive = i === ai;
        const past = i < ai;
        return (
          <React.Fragment key={s.id}>
            {i > 0 && (
              <svg width={34} height={size} style={{ overflow: "visible" }}>
                <line
                  x1={7}
                  y1={size / 2}
                  x2={25}
                  y2={size / 2}
                  stroke={i <= ai ? colors.inkSoft : colors.rule}
                  strokeWidth={2}
                />
                <path
                  d={`M 20 ${size / 2 - 5} L 26 ${size / 2} L 20 ${size / 2 + 5}`}
                  fill="none"
                  stroke={i <= ai ? colors.inkSoft : colors.rule}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
            <div
              style={{
                fontFamily: fonts.mono,
                fontSize: size,
                fontWeight: isActive ? 700 : 400,
                lineHeight: 1,
                padding: `${size * 0.32}px ${size * 0.5}px`,
                borderRadius: 999,
                color: isActive ? colors.card : past ? colors.inkSoft : colors.inkFaint,
                background: isActive ? colors.pen : "transparent",
                border: `2px solid ${isActive ? colors.pen : "transparent"}`,
              }}
            >
              {s.label}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};
