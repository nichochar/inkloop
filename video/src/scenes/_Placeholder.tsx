/** Placeholder body for stub scenes. Delete the import once a scene is built. */
import React from "react";
import { colors, fonts, type } from "../theme";

export const Placeholder: React.FC<{ chapter: string; title: string }> = ({ chapter, title }) => (
  <div
    style={{
      position: "absolute",
      inset: 40,
      border: `3px dashed ${colors.rule}`,
      borderRadius: 18,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 18,
    }}
  >
    <div style={{ fontFamily: fonts.mono, fontSize: type.label, color: colors.red }}>chapter {chapter}</div>
    <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.h1, color: colors.inkFaint }}>{title}</div>
  </div>
);
