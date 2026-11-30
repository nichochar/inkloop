/**
 * Chapter 13 · Architecture: two Workers. The diagram builds in layers, one
 * per spoken line: the two boxes; the hub's credentials, state, entry points
 * and outbound APIs; press, its four methods and the service binding it is
 * called over; the security split (hostile bytes are only ever opened in
 * press, read from the shared R2 bucket). It ends on the complete diagram
 * with the repo layout as a legend.
 *
 * Facts: apps/hub/wrangler.jsonc, apps/press/wrangler.jsonc,
 * apps/hub/migrations/0001_init.sql, packages/core/src/press.ts,
 * apps/{hub,press}/package.json.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Connector, DrawPath, HandNote, appear, fadeIn, progress } from "../components";
import { colors, fonts, type } from "../theme";
import { At, ClockIcon, Cylinder, DocIcon, KeyIcon, Mono, Serif, alongPolyline, polyPath } from "./parts/ch10to15/common";
import { lines } from "../narration";

export const meta = { id: "S13", chapter: "13", title: "Architecture: two Workers" };

// The last line holds 1 s so the diagram can complete (binding, shared R2, legend).
export const C = buildCaptions(lines("S13", [0, 0, 0, 1]), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// ---- layout (content box 1728 x 720) ----
const HUB = { x: 300, y: 80, w: 700, h: 530 };
const PRESS = { x: 1240, y: 80, w: 488, h: 530 };
const IN_X = 410; // left edge of the hub's interior content
const R2 = { x: 930, y: 648, w: 420, h: 72 };
const BIND_Y = 290;
const HUB_R2_X = 960;
const PRESS_R2_X = 1300;
const PORTS = [
  { name: "fetch", label: "HTTP API", y: 236, half: 52 },
  { name: "email", label: "inbound email", y: 316, half: 52 },
  { name: "queue", label: "from inkloop-jobs", y: 396, half: 52 },
  { name: "scheduled", label: "every 5 min", y: 540, half: 100 },
];
const EXT = ["Dropbox", "Anthropic + Gemini", "GitHub", "Notion"];
const EXT_CX = [366, 590, 806, 944];
const TABLES = ["tokens", "items", "ink", "reviews", "deliveries", "inbound", "kv", "events"];
const METHODS = ["typeset", "inspectInk", "analyzeInk", "crop"];

/** Centered absolutely-positioned chip that springs in (centering kept outside the spring transform). */
const CenterAt: React.FC<{ x: number; y: number; at: number; children: React.ReactNode }> = ({ x, y, at, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: x, top: y, transform: "translate(-50%, -50%)" }}>
      <div style={{ ...appear(frame, fps, at, { distance: 8 }) }}>{children}</div>
    </div>
  );
};

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const [c0, c1, c2, c3] = [0, 1, 2, 3].map(C.cue);

  // line 0: "Underneath are two Cloudflare Workers, on the $5 plan."
  const planAt = c0 + 68;
  // line 1, in the order it names them: "The hub holds every credential and all
  // state: D1 for records, R2 for files, one queue for work, and a cron every five minutes."
  const credsAt = c1 + 18;
  const extAt = c1 + 36; // what the credentials are for (quiet)
  const d1At = c1 + 88;
  const r2At = c1 + 124;
  const queueAt = c1 + 160;
  const cronAt = c1 + 202;
  const portsAt = c1 + 216;
  // line 2: "Press does the risky work: typesetting, and parsing untrusted markdown,
  // PDFs and ink files. It has no credentials and no public URL."
  const pressBodyAt = c2 + 8;
  const bindAt = c2 + 28; // the hub hands press its work over the binding
  const rpcAt = c2 + 48;
  const methodAt = [c2 + 70, c2 + 112, c2 + 126, c2 + 140];
  const noCredsAt = c2 + 236;
  // line 3: "That split is the security model: hostile input is only parsed where
  // there is nothing to steal."
  const hostileAt = c3 + 4;
  const hubNoteAt = c3 + 70;
  const pressR2At = c3 + 70;
  const pressLitAt = c3 + 96;
  const stealAt = c3 + 136;
  const hostileOut = c3 + 192;
  // after the speech (1 s hold): the complete diagram
  const byKeyAt = c3 + 200;
  const legendAt = c3 + 198;

  const pressLit = progress(frame, pressLitAt, 16) * (1 - progress(frame, hostileOut + 10, 20));
  const gapX = (HUB.x + HUB.w + PRESS.x) / 2;

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ============ line 0: the two Workers ============ */}
      <WorkerBox box={HUB} at={c0 + 8} titleX={110} title="inkloop-hub" sub="Cloudflare Worker · TypeScript" path="apps/hub · packages/interpret" pathAt={legendAt} />
      <WorkerBox
        box={PRESS}
        at={c0 + 28}
        titleX={28}
        title="inkloop-press"
        sub="Cloudflare Worker · TypeScript"
        path={"apps/press · packages/ink\npackages/render"}
        pathAt={legendAt + 8}
        redGlow={pressLit}
      />
      <At x={PRESS.x - 40} y={0} w={PRESS.w + 40} at={planAt} style={{ display: "flex", justifyContent: "flex-end" }}>
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: 12,
            padding: "6px 18px",
            borderRadius: 30,
            border: `2px solid ${colors.rule}`,
            background: colors.card,
            whiteSpace: "nowrap",
          }}
        >
          <Serif size={type.small} color={colors.inkSoft}>
            Workers paid plan
          </Serif>
          <Serif size={type.label} weight={700}>
            $5 / month
          </Serif>
        </div>
      </At>

      {/* ============ line 1: hub credentials, state, entry points, outbound ============ */}
      {/* credentials */}
      <At x={IN_X} y={432} w={570} at={credsAt}>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <KeyIcon size={42} color={colors.pen} />
          <Serif size={type.label} weight={600} color={colors.pen}>
            holds every credential
          </Serif>
        </div>
        <div style={{ marginTop: 4, marginLeft: 58, fontFamily: fonts.serif, fontSize: type.small, lineHeight: 1.3, color: colors.inkSoft, opacity: fadeIn(frame, credsAt + 18) }}>
          Dropbox, model keys, GitHub, Notion,
          <br />
          admin token, signing keys
        </div>
        <div style={{ marginTop: 6, marginLeft: 58, fontFamily: fonts.serif, fontSize: type.small, color: colors.red, opacity: fadeIn(frame, hubNoteAt) }}>
          never parses hostile binary formats
        </div>
      </At>

      {/* D1 */}
      <At x={IN_X} y={190} w={570} at={d1At}>
        <div style={{ display: "flex", gap: 18 }}>
          <Cylinder w={52} h={66} />
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 14 }}>
              <Serif size={34} weight={700}>
                D1
              </Serif>
              <Serif size={type.small} color={colors.inkSoft}>
                records
              </Serif>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 8px", marginTop: 6, width: 500 }}>
              {TABLES.map((t, i) => (
                <span
                  key={t}
                  style={{
                    fontFamily: fonts.mono,
                    fontSize: type.small,
                    color: colors.ink,
                    padding: "1px 8px",
                    borderRadius: 6,
                    background: colors.paperDeep,
                    ...appear(frame, fps, d1At + 8 + i * 3, { distance: 6 }),
                  }}
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
        </div>
      </At>

      {/* Queue */}
      <At x={IN_X} y={340} w={570} at={queueAt}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <QueueIcon />
          <div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
              <Serif size={30} weight={700}>
                Queue
              </Serif>
              <Mono>inkloop-jobs</Mono>
            </div>
            <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, opacity: fadeIn(frame, queueAt + 12), whiteSpace: "nowrap" }}>
              + dead-letter queue <span style={{ fontFamily: fonts.mono }}>…-dlq</span>
            </div>
          </div>
        </div>
      </At>

      {/* R2 (outside both, shared) */}
      <At x={R2.x} y={R2.y} w={R2.w} h={R2.h} at={r2At}>
        <div
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            gap: 16,
            padding: "0 20px",
            borderRadius: 12,
            border: `2.5px solid ${colors.ink}`,
            background: colors.card,
            whiteSpace: "nowrap",
          }}
        >
          <Cylinder w={34} h={44} />
          <Serif size={30} weight={700}>
            R2
          </Serif>
          <Mono>inkloop-artifacts</Mono>
        </div>
      </At>
      <Connector from={[HUB_R2_X, HUB.y + HUB.h]} to={[HUB_R2_X, R2.y - 4]} at={r2At + 8} duration={10} width={2.5} />

      {/* entry points on the hub's left edge */}
      <div
        style={{
          position: "absolute",
          left: 8,
          top: 140,
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.inkFaint,
          opacity: fadeIn(frame, cronAt),
        }}
      >
        entry points
      </div>
      {PORTS.map((p, i) => {
        const at = p.name === "queue" ? queueAt + 16 : p.name === "scheduled" ? cronAt : portsAt + i * 10;
        return (
          <React.Fragment key={p.name}>
            <Connector from={[8, p.y]} to={[HUB.x - p.half - 8, p.y]} at={at + 6} duration={12} width={2.5} color={colors.inkSoft} />
            <div
              style={{
                position: "absolute",
                left: 8,
                top: p.y - 42,
                fontFamily: fonts.serif,
                fontSize: type.small,
                color: colors.inkSoft,
                whiteSpace: "nowrap",
                opacity: fadeIn(frame, at + 12),
              }}
            >
              {p.label}
            </div>
            <CenterAt x={HUB.x} y={p.y} at={at}>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  fontFamily: fonts.mono,
                  fontSize: type.small,
                  fontWeight: 500,
                  padding: "6px 12px",
                  borderRadius: 8,
                  background: colors.ink,
                  color: colors.card,
                  whiteSpace: "nowrap",
                }}
              >
                {p.name === "scheduled" && <ClockIcon size={24} color={colors.ink} handAngle={progress(frame, cronAt, 50) * 360} />}
                {p.name}
              </span>
            </CenterAt>
          </React.Fragment>
        );
      })}

      {/* outbound APIs above the hub */}
      <div
        style={{
          position: "absolute",
          left: 8,
          top: 4,
          fontFamily: fonts.serif,
          fontStyle: "italic",
          fontSize: type.small,
          color: colors.inkSoft,
          opacity: fadeIn(frame, extAt),
        }}
      >
        calls out to
      </div>
      {EXT.map((e, i) => (
        <React.Fragment key={e}>
          <CenterAt x={EXT_CX[i]} y={20} at={extAt + i * 6}>
            <span
              style={{
                display: "inline-block",
                fontFamily: fonts.serif,
                fontSize: type.small,
                padding: "2px 12px",
                borderRadius: 8,
                border: `2px solid ${colors.rule}`,
                background: colors.card,
                whiteSpace: "nowrap",
              }}
            >
              {e}
            </span>
          </CenterAt>
          <Connector from={[EXT_CX[i], HUB.y - 3]} to={[EXT_CX[i], 44]} at={extAt + 8 + i * 6} duration={8} width={2.5} color={colors.inkSoft} />
        </React.Fragment>
      ))}

      {/* ============ line 2: press ============ */}
      <At x={PRESS.x + 28} y={226} w={PRESS.w - 56} at={pressBodyAt}>
        <Serif size={30} weight={600}>
          Typst WASM typesetting
          <br />+ ink analysis
        </Serif>
      </At>
      <div style={{ position: "absolute", left: PRESS.x + 28, top: 330, width: PRESS.w - 56, display: "flex", flexWrap: "wrap", gap: 10 }}>
        {METHODS.map((m, i) => (
          <span
            key={m}
            style={{
              fontFamily: fonts.mono,
              fontSize: type.small,
              padding: "5px 12px",
              borderRadius: 8,
              border: `2px solid ${colors.pen}`,
              color: colors.pen,
              background: colors.penSoft,
              ...appear(frame, fps, methodAt[i], { distance: 8 }),
            }}
          >
            {m}()
          </span>
        ))}
      </div>
      <div style={{ position: "absolute", left: PRESS.x + 28, top: 470, width: PRESS.w - 56 }}>
        {["no credentials", "no routes, no public URL", "only an R2 binding"].map((t, i) => (
          <div
            key={t}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              fontFamily: fonts.serif,
              fontSize: type.small,
              lineHeight: 1.45,
              color: i < 2 ? colors.red : colors.inkSoft,
              opacity: fadeIn(frame, noCredsAt + i * 14),
            }}
          >
            <span style={{ fontFamily: fonts.mono, width: 18 }}>{i < 2 ? "×" : "·"}</span>
            {t}
          </div>
        ))}
      </div>

      {/* ============ line 3: hostile input only parsed in press ============ */}
      <HostilePath at={hostileAt} out={hostileOut} />
      <div style={{ opacity: 1 - progress(frame, hostileOut + 10, 16) }}>
        <HandNote x={1048} y={392} text={"parsed here:\nnothing\nto steal"} size={42} at={stealAt} duration={44} color={colors.red} rotate={-4} />
      </div>

      {/* ============ service binding (line 2) + shared R2 (line 3) ============ */}
      <Connector from={[HUB.x + HUB.w + 4, BIND_Y]} to={[PRESS.x - 6, BIND_Y]} at={bindAt} duration={16} width={3.5} color={colors.pen} />
      <div
        style={{
          position: "absolute",
          left: gapX,
          top: BIND_Y - 40,
          transform: "translate(-50%, -50%)",
          textAlign: "center",
          fontFamily: fonts.serif,
          fontSize: type.small,
          lineHeight: 1.15,
          color: colors.pen,
          fontWeight: 600,
          opacity: fadeIn(frame, bindAt + 8),
          whiteSpace: "nowrap",
        }}
      >
        service
        <br />
        binding (RPC)
      </div>
      <RpcCall at={rpcAt} />
      <Connector from={[PRESS_R2_X, PRESS.y + PRESS.h]} to={[PRESS_R2_X, R2.y - 4]} at={pressR2At} duration={10} width={2.5} />
      <div
        style={{
          position: "absolute",
          left: PRESS_R2_X + 16,
          top: PRESS.y + PRESS.h + 4,
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.inkSoft,
          whiteSpace: "nowrap",
          opacity: fadeIn(frame, hostileOut + 8, 12), // after the hostile path (which crosses it) fades
        }}
      >
        reads + writes
      </div>
      <div
        style={{
          position: "absolute",
          left: R2.x + R2.w + 28,
          top: R2.y + 2,
          width: 380,
          fontFamily: fonts.hand,
          fontWeight: 700,
          fontSize: 38,
          lineHeight: 0.95,
          color: colors.pen,
          opacity: fadeIn(frame, byKeyAt, 16),
        }}
      >
        big files passed by key,
        <br />
        not copied
      </div>
      <div
        style={{
          position: "absolute",
          left: gapX,
          top: BIND_Y + 108,
          transform: "translate(-50%, -50%)",
          textAlign: "center",
          fontFamily: fonts.mono,
          fontSize: type.small,
          lineHeight: 1.25,
          color: colors.pen,
          opacity: fadeIn(frame, legendAt + 14),
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontFamily: fonts.serif, color: colors.inkSoft }}>shared contract:</span>
        <br />
        packages/core
      </div>
      <Legend at={legendAt + 20} />
    </SceneFrame>
  );
};

/** One Worker: outlined box with title, subtitle, and a repo-path legend that replaces the subtitle later. */
const WorkerBox: React.FC<{
  box: { x: number; y: number; w: number; h: number };
  at: number;
  titleX: number;
  title: string;
  sub: string;
  path: string;
  pathAt: number;
  redGlow?: number;
}> = ({ box, at, titleX, title, sub, path, pathAt, redGlow = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = appear(frame, fps, at, { distance: 16 });
  const pathO = fadeIn(frame, pathAt, 16);
  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        boxSizing: "border-box",
        borderRadius: 16,
        border: `3px solid ${redGlow > 0.5 ? colors.red : colors.ink}`,
        background: colors.card,
        boxShadow: `0 0 0 ${8 * redGlow}px ${colors.redSoft}, 0 8px 24px rgba(60,45,20,0.08)`,
        ...a,
      }}
    >
      <div style={{ position: "absolute", left: titleX, top: 14, right: 20 }}>
        <div style={{ fontFamily: fonts.serif, fontWeight: 700, fontSize: 42, lineHeight: 1.1, color: colors.ink }}>{title}</div>
        <div style={{ position: "relative", height: 34 }}>
          <div style={{ position: "absolute", fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, opacity: 1 - pathO, whiteSpace: "nowrap" }}>{sub}</div>
          <div style={{ position: "absolute", fontFamily: fonts.mono, fontSize: type.small, color: colors.pen, opacity: pathO, whiteSpace: "pre", lineHeight: 1.2 }}>
            {path}
          </div>
        </div>
      </div>
    </div>
  );
};

/** Three-slot queue glyph. */
const QueueIcon: React.FC = () => (
  <svg width={56} height={40} viewBox="0 0 60 40" style={{ flex: "none" }}>
    <rect x={1.5} y={6} width={57} height={28} rx={6} fill={colors.paperDeep} stroke={colors.ink} strokeWidth={2.5} />
    {[12, 26, 40].map((x) => (
      <rect key={x} x={x} y={12} width={10} height={16} rx={2} fill={colors.ink} opacity={0.75} />
    ))}
  </svg>
);

/** Untrusted bytes: stored by the hub in R2 unopened, parsed only in press. */
const HostilePath: React.FC<{ at: number; out: number }> = ({ at, out }) => {
  const frame = useCurrentFrame();
  const pts: [number, number][] = [
    [120, 640],
    [120, 690],
    [R2.x - 6, 690],
  ];
  const pts2: [number, number][] = [
    [R2.x + R2.w + 6, 668],
    [1440, 668],
    [1440, PRESS.y + PRESS.h + 4],
  ];
  const o = 1 - progress(frame, out, 16);
  if (frame < at || o <= 0) return null;
  const t1 = progress(frame, at + 26, 40);
  const t2 = progress(frame, at + 74, 22);
  const tok = t2 > 0 ? alongPolyline(pts2, t2) : alongPolyline(pts, t1);
  const tokO = fadeIn(frame, at + 20, 8) * (1 - progress(frame, at + 96, 10));
  return (
    <div style={{ position: "absolute", inset: 0, opacity: o }}>
      <div
        style={{
          position: "absolute",
          left: 8,
          top: 598,
          padding: "2px 12px",
          borderRadius: 8,
          border: `2px dashed ${colors.red}`,
          background: colors.redSoft,
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.red,
          whiteSpace: "nowrap",
          opacity: fadeIn(frame, at),
        }}
      >
        .md .pdf .mark
      </div>
      <DrawPath d={polyPath(pts)} at={at + 10} duration={30} color={colors.red} width={3} dashed />
      <DrawPath d={polyPath(pts2)} at={at + 70} duration={18} color={colors.red} width={3} dashed />
      <div
        style={{
          position: "absolute",
          left: 160,
          top: 646,
          fontFamily: fonts.serif,
          fontStyle: "italic",
          fontSize: type.small,
          color: colors.red,
          opacity: fadeIn(frame, at + 30),
          whiteSpace: "nowrap",
        }}
      >
        untrusted bytes: the hub stores them, press opens them
      </div>
      <div style={{ position: "absolute", left: tok[0] - 14, top: tok[1] - 18, opacity: tokO }}>
        <DocIcon w={28} color={colors.red} fill="#FBEFF0" />
      </div>
    </div>
  );
};

/** A call travelling hub -> press over the binding, labelled with the method. */
const RpcCall: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  if (frame < at) return null;
  const x1 = HUB.x + HUB.w + 10;
  const x2 = PRESS.x - 16;
  const go = progress(frame, at, 24);
  const dotO = fadeIn(frame, at, 6) * (1 - progress(frame, at + 26, 8));
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: x1 + (x2 - x1) * go - 9,
          top: BIND_Y - 9,
          width: 18,
          height: 18,
          borderRadius: 9,
          background: colors.pen,
          boxShadow: `0 0 0 6px ${colors.penSoft}`,
          opacity: dotO,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: (HUB.x + HUB.w + PRESS.x) / 2,
          top: BIND_Y + 30,
          transform: "translate(-50%, -50%)",
          fontFamily: fonts.mono,
          fontSize: 25,
          color: colors.pen,
          whiteSpace: "nowrap",
          opacity: fadeIn(frame, at + 20, 12),
        }}
      >
        typeset(itemId)
      </div>
    </>
  );
};

/** Clients of the hub's HTTP API (repo legend). */
const Legend: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  return (
    <div style={{ position: "absolute", left: 8, top: 640, width: 860, opacity: fadeIn(frame, at, 16) }}>
      <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft }}>clients of the HTTP API:</div>
      <div style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.pen, marginTop: 2, whiteSpace: "nowrap" }}>
        apps/cli · apps/plugin · skill/inkloop · examples/github
      </div>
    </div>
  );
};
