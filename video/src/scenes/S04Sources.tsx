/**
 * Chapter 04 · Sources: four ways in. Four inlet rows funnel into one Item.
 * Line 1 builds the rows and lights the HTTP API and its thin clients; line 2
 * lights the three reading sources, then swaps the details for each source's
 * auth and dedupe key and shows a retry bouncing off the same Item.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Chip, Connector, HandNote, appear, fadeIn, progress } from "../components";
import { colors, fonts, radius, type } from "../theme";
import { DocIcon, M } from "./parts/ch04to09/helpers";
import { lines } from "../narration";

export const meta = { id: "S04", chapter: "04", title: "Sources: four ways in" };

export const C = buildCaptions(lines("S04"), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// Layout (content box 1728 x 690)
const ROW_W = 1290;
const ROW_H = 152;
const ROW_GAP = 160 + 6;
const ROW_Y0 = 12;
const LEFT_W = 600;
const ITEM = { x: 1420, y: 150, w: 308, h: 250 };

type Src = {
  name: string;
  where: React.ReactNode;
  profile: "review" | "read";
  auth: string;
  key: string;
};
const SOURCES: Src[] = [
  { name: "HTTP API", where: <M>POST /v1/items</M>, profile: "review", auth: "bearer token", key: "Idempotency-Key" },
  { name: "Email", where: <M>in@inkloop.nicholascharriere.com</M>, profile: "read", auth: "dmarc=pass + From allowlist", key: "Message-ID" },
  { name: "Dropbox inbox", where: <M>/Inkloop/inbox/</M>, profile: "read", auth: "the Dropbox token", key: "path + content hash" },
  { name: "URL", where: <M>inkloop send https://…</M>, profile: "read", auth: "token with submit", key: "the URL" },
];

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1] = [0, 1].map(C.cue);
  // Beats inside the two spoken lines (frames; ~0.4 s per word).
  const http = c0 + 62; // "The HTTP API is the core"
  const keys = c1 + 140; // "Each source has its own dedupe key"
  const retry = c1 + 222; // "so a retry never creates a second document"

  // focus: which rows are emphasised
  const focusHttp = progress(frame, http, 14) * (1 - progress(frame, c1, 14));
  const focusRead = progress(frame, c1, 14) * (1 - progress(frame, keys, 14));
  const detailsOut = keys; // details give way to auth / dedupe

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} stage="source" track={C}>
      {SOURCES.map((s, i) => {
        const y = ROW_Y0 + i * ROW_GAP;
        const at = c0 + 4 + i * 8; // "There are four ways in"
        const a = appear(frame, fps, at, { from: "left", distance: 24 });
        const isRead = i > 0;
        const focus = isRead ? focusRead : focusHttp;
        const other = isRead ? focusHttp : focusRead;
        const dim = 1 - 0.55 * other;
        return (
          <React.Fragment key={s.name}>
            <div
              style={{
                position: "absolute",
                left: 0,
                top: y,
                width: ROW_W,
                height: ROW_H,
                boxSizing: "border-box",
                borderRadius: radius.card,
                background: colors.card,
                border: `2.5px solid ${focus > 0.5 ? colors.pen : colors.rule}`,
                boxShadow: focus > 0 ? `0 0 0 ${6 * focus}px ${colors.penSoft}, 0 8px 22px rgba(60,45,20,0.08)` : "0 8px 22px rgba(60,45,20,0.07)",
                ...a,
                opacity: (a.opacity as number) * dim,
              }}
            >
              {/* left: name, profile, where */}
              <div style={{ position: "absolute", left: 30, top: 24, width: LEFT_W - 40 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 40, lineHeight: 1.1, color: focus > 0.5 ? colors.pen : colors.ink }}>{s.name}</span>
                  <span style={{ opacity: fadeIn(frame, at + 16, 12) }}>
                    <Chip tone={s.profile === "review" ? "pen" : "faint"}>{s.profile}</Chip>
                  </span>
                </div>
                <div style={{ marginTop: 18, fontSize: 30, color: colors.inkSoft }}>{s.where}</div>
              </div>
              {/* divider */}
              <div style={{ position: "absolute", left: LEFT_W, top: 22, bottom: 22, width: 2, background: colors.rule }} />
              {/* right: details (captions 2/3), then auth + dedupe (caption 4) */}
              <div style={{ position: "absolute", left: LEFT_W + 32, top: 0, right: 24, height: ROW_H }}>
                <Details i={i} c1={c0} c2={c1} out={detailsOut} />
                <AuthKey s={s} at={keys + 10 + i * 10} />
              </div>
            </div>
            {/* funnel connector into the Item */}
            <Connector
              from={[ROW_W + 10, y + ROW_H / 2]}
              to={[ITEM.x - 12, ITEM.y + 70 + i * 36]}
              at={c0 + 28 + i * 5}
              duration={16}
              color={focus > 0.5 ? colors.pen : colors.inkSoft}
              width={2.5}
            />
          </React.Fragment>
        );
      })}

      {/* the Item */}
      <ItemBox at={c0 + 40} />

      {/* end of line 2: a retry hits the same Item */}
      <Retry at={retry} />
    </SceneFrame>
  );
};

/** Per-row detail lines: the HTTP row's thin clients during line 1 (cue `c1`), the reading rows from line 2 (cue `c2`). */
const Details: React.FC<{ i: number; c1: number; c2: number; out: number }> = ({ i, c1, c2, out }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const o = 1 - progress(frame, out, 12);
  if (o <= 0) return null;
  const line = (at: number, children: React.ReactNode, key: string) => (
    <div key={key} style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 1.3, color: colors.ink, ...appear(frame, fps, at, { distance: 10, from: "left" }) }}>
      {children}
    </div>
  );
  const box: React.CSSProperties = { position: "absolute", inset: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 10, opacity: o };
  if (i === 0)
    return (
      <div style={box}>
        {line(c1 + 236, <span style={{ color: colors.inkSoft, fontStyle: "italic" }}>thin clients of the API:</span>, "l")}
        <div style={{ display: "flex", gap: 12 }}>
          {["CLI", "agent skill", "GitHub Action"].map((t, k) => (
            // each chip on its name: "the CLI, the agent skill and the GitHub Action"
            <span key={t} style={appear(frame, fps, c1 + [138, 168, 204][k], { distance: 10 })}>
              <Chip tone="pen" size={28}>
                {t}
              </Chip>
            </span>
          ))}
        </div>
      </div>
    );
  const at = c2 + 4 + (i - 1) * 26; // "Email, a Dropbox folder and URL fetch"
  if (i === 1)
    return (
      <div style={box}>
        {line(at, <>PDF attachment → a PDF item, otherwise the body is typeset</>, "a")}
        {line(at + 12, <><M color={colors.pen}>in+review@</M> switches the profile to review</>, "b")}
      </div>
    );
  if (i === 2)
    return (
      <div style={box}>
        {line(at, <>accepts <M>.md .txt .html .pdf .url .webloc</M></>, "a")}
        {line(at + 12, <>then moves them to <M>/Inkloop/inbox/processed/</M></>, "b")}
      </div>
    );
  return <div style={box}>{line(at, <>the hub fetches the page itself</>, "a")}</div>;
};

/** Auth and dedupe key for a row (caption 4). */
const AuthKey: React.FC<{ s: Src; at: number }> = ({ s, at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const cell = (label: string, value: string, tone: "ink" | "red", delay: number) => (
    <div style={{ display: "flex", alignItems: "center", gap: 10, ...appear(frame, fps, at + delay, { distance: 10, from: "left" }) }}>
      <span style={{ width: 150, fontFamily: fonts.serif, fontStyle: "italic", fontSize: 28, color: colors.inkSoft }}>{label}</span>
      <Chip tone={tone} size={27}>
        {value}
      </Chip>
    </div>
  );
  if (frame < at) return null;
  return (
    <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 14 }}>
      {cell("auth", s.auth, "ink", 0)}
      {cell("dedupe key", s.key, "red", 8)}
    </div>
  );
};

const ItemBox: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div
      style={{
        position: "absolute",
        left: ITEM.x,
        top: ITEM.y,
        width: ITEM.w,
        height: ITEM.h,
        boxSizing: "border-box",
        padding: "26px 28px",
        borderRadius: radius.card,
        background: colors.card,
        border: `3px solid ${colors.ink}`,
        boxShadow: "0 10px 28px rgba(60,45,20,0.12)",
        ...appear(frame, fps, at, { distance: 16, scale: true }),
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <DocIcon size={40} />
        <span style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: type.h2, lineHeight: 1, color: colors.ink }}>Item</span>
      </div>
      <div style={{ marginTop: 22, display: "flex", flexDirection: "column", gap: 12, fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft }}>
        <div style={{ opacity: fadeIn(frame, at + 14, 12) }}>itm_3f9c…</div>
        <div style={{ opacity: fadeIn(frame, at + 22, 12) }}>
          status <span style={{ color: colors.pen, fontWeight: 700 }}>received</span>
        </div>
        <div style={{ opacity: fadeIn(frame, at + 30, 12) }}>profile</div>
      </div>
    </div>
  );
};

/** A second copy of the same document arrives and is matched to the first Item. */
const Retry: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const x = ITEM.x;
  const y = ITEM.y + ITEM.h + 62;
  return (
    <div style={{ position: "absolute", left: 0, top: 0, opacity: fadeIn(frame, at, 12) }}>
      <div style={{ position: "absolute", left: x, top: y, display: "flex", alignItems: "center", gap: 12, ...appear(frame, fps, at, { distance: 14 }) }}>
        <DocIcon size={34} />
        <span style={{ fontFamily: fonts.mono, fontSize: 26, color: colors.inkSoft, whiteSpace: "nowrap" }}>retry, same key</span>
      </div>
      <Connector from={[x + 15, y - 8]} to={[x + 15, ITEM.y + ITEM.h + 8]} at={at + 18} duration={12} color={colors.red} width={2.5} bend={0} />
      <HandNote x={x} y={y + 50} text={"same Item,\nno second copy"} size={44} at={at + 30} duration={40} color={colors.red} rotate={-2} />
    </div>
  );
};
