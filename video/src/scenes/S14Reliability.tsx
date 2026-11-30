/**
 * Chapter 14 · Reliability. D1 is the source of truth, the queue carries ids
 * only, a failing step retries with backoff then dead-letters, a lost message
 * is recovered by the cron sweep, and every transition lands in `events`.
 *
 * Facts: apps/hub/src/pipeline/jobs.ts (job types, QUEUE_MAX_RETRIES = 5,
 * backoff 15·2^n s), apps/hub/src/pipeline/cron.ts (STUCK_AFTER_MS 15 min,
 * review 25 min, MAX_REQUEUES = 3, "cron.requeue" event), apps/hub/wrangler.jsonc.
 */
import React from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { SceneFrame, buildCaptions, Connector, DrawPath, HandNote, appear, fadeIn, progress } from "../components";
import { lines } from "../narration";
import { colors, fonts, type } from "../theme";
import { At, ClockIcon, Cylinder, Mono, Serif, vis } from "./parts/ch10to15/common";

export const meta = { id: "S14", chapter: "14", title: "Reliability" };

// The last line holds 0.4 s so the trail's closing sentence can be read.
export const C = buildCaptions(lines("S14", [0, 0, 0, 0, 0.4]), { leadIn: 0.5, leadOut: 0.7 });
export const durationInFrames = C.durationInFrames;

// ---- layout (content box 1728 x 720) ----
const RULES = { x: 0, y: 0, w: 880, h: 214 };
const D1 = { x: 940, y: 0, w: 788, h: 214 };
const LANE = { x: 0, y: 274, w: 1420, h: 76 };
const CONSUMER = { x: 1452, y: 256, w: 276, h: 112 };
const LANE_MID = LANE.y + LANE.h / 2;
const PANEL_Y = 428;
const SPEED = 9; // px per frame along the lane
const LANE_END = LANE.x + LANE.w - 12;

type Msg = { label: string; id?: string; spawn: number; tone?: "ink" | "red" | "pen"; stopX?: number; lostAt?: number; speed?: number };
/** The re-enqueued message travels faster so it arrives on "never loses it". */
const RESEND_SPEED = 16;

const CYCLE: Array<[string, string?]> = [
  ["render", "itm_8b21"],
  ["ink.observed", "itm_a7e3"],
  ["device.poll"],
  ["interpret", "itm_a7e3"],
  ["sink", "dlv_51d0"],
  ["source.poll", "inbox"],
  ["deliver", "itm_8b21"],
];

export const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const [c0, c1, c2, c3, c4] = [0, 1, 2, 3, 4].map(C.cue);

  // ---- story beats ----
  // line 1: "D1 is the source of truth" (0 s), "Queue messages carry only ids" (~2.5 s),
  // "and every handler is idempotent" (~5.2 s)
  const topAt = c1 + 4;
  const laneAt = c1 + 56;
  const rulesAt = c1 + 76;
  const ruleAt = [rulesAt, c1 + 156, c1 + 196];
  const rereadAt = c1 + 160;
  const anatomyAt = c1 + 100;
  // line 2: "A failed step retries" (0 s), "with backoff" (~2.2 s), "then lands in a dead-letter queue" (~2.9 s)
  const attemptGaps = [0, 10, 12, 14, 16, 18]; // frames between attempts on screen (grow like the backoff)
  const attempts: number[] = [];
  attemptGaps.reduce((acc, g) => {
    attempts.push(acc + g);
    return acc + g;
  }, c2 + 6);
  const dlqAt = attempts[5] + 14;
  const failedAt = dlqAt + 16;
  // line 3: "A cron sweep" (0 s), "re-enqueues anything stuck" (~1 s), "so a lost message" (~2.8 s),
  // "delays work" (~4.1 s), "but never loses it" (~5.1 s)
  const lostX = 640;
  const lostAt = c3 + 16;
  const lostSpawn = lostAt - Math.round(lostX / SPEED);
  const cronAt = c3 + 22;
  const findAt = c3 + 40;
  const reqAt = findAt + 24;
  const arcAt = c3 + 66;
  const reSpawn = arcAt + 14;
  const reArrive = reSpawn + Math.round(LANE_END / RESEND_SPEED);
  // line 4: "And every transition" (0 s), "is written to an audit trail" (~1.5 s)
  const trailAt = c4 + 4;

  // ---- messages on the lane ----
  const msgs: Msg[] = [];
  let k = 0;
  for (let t = laneAt + 8; t < durationInFrames; t += 44) {
    // keep clear of the lost message, and of the faster re-enqueued one (so it never overtakes a chip)
    if (Math.abs(t - lostSpawn) < 48 || (t > reSpawn - 80 && t < reSpawn + 48)) continue;
    const [label, id] = CYCLE[k % CYCLE.length];
    msgs.push({ label, id, spawn: t });
    k++;
  }
  msgs.push({ label: "deliver", id: "itm_3f9c", spawn: lostSpawn, stopX: lostX, lostAt });
  msgs.push({ label: "deliver", id: "itm_3f9c", spawn: reSpawn, tone: "pen", speed: RESEND_SPEED });

  // consumer flashes red on failed attempts
  const flash = attempts.reduce((m, a) => Math.max(m, frame >= a && frame < a + 14 ? 1 - (frame - a) / 14 : 0), 0);

  // D1 row states
  const row3f9c = frame >= reArrive + 6 ? "delivered" : "rendered";
  const rowC04e = frame >= failedAt ? "failed" : "done";
  const stuckGlow = vis(frame, findAt, reArrive + 6, 10, 14);

  // panels
  const introO = 1 - progress(frame, c1 - 6, 14);
  const anatomyO = vis(frame, anatomyAt, c2 - 4);
  const retryO = vis(frame, c2, c3 - 4);
  const cronO = vis(frame, c3 + 2, c4 - 2);
  const trailO = fadeIn(frame, trailAt - 6, 14);

  return (
    <SceneFrame chapter={meta.chapter} title={meta.title} track={C}>
      {/* ============ caption 0: hours vs short-lived runs ============ */}
      {introO > 0 && <Intro at={c0} opacity={introO} />}

      {/* ============ caption 1: D1, ids-only queue, idempotent handlers ============ */}
      <At x={D1.x} y={D1.y} w={D1.w} h={D1.h} at={topAt}>
        <div
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            borderRadius: 14,
            border: `2.5px solid ${colors.ink}`,
            background: colors.card,
            padding: "14px 22px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <Cylinder w={30} h={38} />
            <Serif size={34} weight={700}>
              D1
            </Serif>
            <Serif size={type.label} weight={600} color={colors.pen}>
              source of truth
            </Serif>
            <Mono color={colors.inkFaint} style={{ marginLeft: "auto" }}>
              items
            </Mono>
          </div>
          <div style={{ marginTop: 8 }}>
            <Row
              id="itm_3f9c…"
              status={row3f9c}
              glow={stuckGlow}
              note={row3f9c === "rendered" && stuckGlow > 0.2 ? "no progress for 15 min" : row3f9c === "delivered" && frame < c4 ? "delayed, not lost" : undefined}
            />
            <Row id="itm_8b21…" status="delivered" />
            <Row id="itm_c04e…" status={rowC04e} note={rowC04e === "failed" ? "+ the error, saved" : undefined} noteTone="red" />
          </div>
        </div>
      </At>

      <At x={RULES.x} y={RULES.y} w={RULES.w} at={rulesAt}>
        {[
          ["Queue messages carry ids only.", ruleAt[0]],
          ["Every handler re-reads D1 and is idempotent.", ruleAt[1]],
          ["Ink is stored by sha256: the same sidecar twice is recorded once.", ruleAt[2]],
        ].map(([t, at], i) => (
          <div key={i} style={{ display: "flex", gap: 14, alignItems: "baseline", marginBottom: 14, opacity: fadeIn(frame, at as number) }}>
            <span style={{ fontFamily: fonts.mono, fontSize: type.small, color: colors.pen, width: 24, flex: "none" }}>{i + 1}</span>
            <span style={{ fontFamily: fonts.serif, fontSize: 32, lineHeight: 1.25, color: colors.ink }}>{t}</span>
          </div>
        ))}
      </At>

      {/* lane */}
      <div
        style={{
          position: "absolute",
          left: LANE.x,
          top: LANE.y,
          width: LANE.w,
          height: LANE.h,
          borderRadius: 38,
          background: colors.paperDeep,
          border: `2px solid ${colors.rule}`,
          opacity: fadeIn(frame, laneAt, 16),
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 24,
          top: LANE.y + LANE.h + 6,
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.inkFaint,
          opacity: fadeIn(frame, laneAt + 10, 16) * (1 - progress(frame, c3 + 20, 12)),
        }}
      >
        queue inkloop-jobs →
      </div>
      <div style={{ position: "absolute", left: 0, top: 0, width: LANE.w, height: 720, overflow: "hidden", pointerEvents: "none" }}>
        {msgs.map((m, i) => (
          <Message key={i} m={m} />
        ))}
      </div>

      {/* consumer */}
      <At x={CONSUMER.x} y={CONSUMER.y} w={CONSUMER.w} h={CONSUMER.h} at={laneAt + 6}>
        <div
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            borderRadius: 14,
            border: `3px solid ${flash > 0 ? colors.red : colors.ink}`,
            boxShadow: `0 0 0 ${10 * flash}px ${colors.redSoft}`,
            background: colors.card,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            padding: "0 20px",
          }}
        >
          <Serif size={32} weight={700}>
            handler
          </Serif>
          <Mono color={colors.inkSoft}>queue consumer</Mono>
        </div>
      </At>
      {/* consumer re-reads D1 by id */}
      <Connector from={[CONSUMER.x + 140, CONSUMER.y - 4]} to={[CONSUMER.x + 140, D1.y + D1.h + 6]} at={rereadAt} duration={10} width={2.5} color={colors.pen} />
      <div
        style={{
          position: "absolute",
          left: CONSUMER.x + 156,
          top: D1.y + D1.h + 8,
          fontFamily: fonts.mono,
          fontSize: type.small,
          color: colors.pen,
          whiteSpace: "nowrap",
          opacity: fadeIn(frame, rereadAt + 6),
        }}
      >
        re-read
      </div>

      {/* message anatomy (caption 1) */}
      {anatomyO > 0 && (
        <div style={{ position: "absolute", left: 0, top: PANEL_Y + 10, width: 1728, opacity: anatomyO, display: "flex", alignItems: "center", gap: 40 }}>
          <div
            style={{
              fontFamily: fonts.mono,
              fontSize: 30,
              lineHeight: 1.45,
              padding: "18px 28px",
              borderRadius: 14,
              background: colors.card,
              border: `2px solid ${colors.rule}`,
              whiteSpace: "pre",
              color: colors.ink,
            }}
          >
            {'{ type: "interpret",\n  itemId: "itm_c04e…",\n  reviewId: "rev_…" }'}
          </div>
          <div style={{ maxWidth: 720 }}>
            <Serif size={type.body} weight={600}>
              A message is a pointer, not the work.
            </Serif>
            <div style={{ fontFamily: fonts.serif, fontSize: type.label, color: colors.inkSoft, marginTop: 10, lineHeight: 1.3 }}>
              The handler looks the row up in D1. Running it twice gives the same result as running it once.
            </div>
          </div>
        </div>
      )}

      {/* ============ caption 2: retries with backoff, then DLQ ============ */}
      {retryO > 0 && <Retries attempts={attempts} dlqAt={dlqAt} failedAt={failedAt} opacity={retryO} />}

      {/* ============ caption 3: lost message, cron sweep ============ */}
      <div style={{ opacity: vis(frame, lostAt + 2, c4 - 10) }}>
        <HandNote x={lostX + 20} y={LANE.y - 60} text="lost" size={50} at={lostAt + 4} color={colors.red} rotate={-4} />
      </div>
      {cronO > 0 && <CronSweep cronAt={cronAt} findAt={findAt} reqAt={reqAt} opacity={cronO} />}
      {/* the sweep re-enqueues from D1 into the start of the lane */}
      <div style={{ opacity: 1 - progress(frame, c4 - 10, 14) }}>
        <DrawPath
          d={`M ${D1.x + 40} ${D1.y + D1.h + 4} C ${D1.x - 120} ${D1.y + D1.h + 70}, 220 ${LANE.y - 40}, 40 ${LANE.y - 6}`}
          at={arcAt}
          duration={22}
          color={colors.pen}
          width={3}
        />
        <DrawPath d={`M 28 ${LANE.y - 26} L 40 ${LANE.y - 6} L 58 ${LANE.y - 22}`} at={arcAt + 20} duration={6} color={colors.pen} width={3} />
        <div
          style={{
            position: "absolute",
            left: 170, // left of the "lost" note, which stays readable on "a lost message"
            top: LANE.y - 54,
            fontFamily: fonts.mono,
            fontSize: type.small,
            color: colors.pen,
            background: colors.paper,
            padding: "0 10px",
            whiteSpace: "nowrap",
            opacity: fadeIn(frame, arcAt + 14),
          }}
        >
          cron re-enqueues itm_3f9c
        </div>
      </div>

      {/* ============ caption 4: audit trail ============ */}
      {trailO > 0 && <Trail at={trailAt} opacity={trailO} />}
    </SceneFrame>
  );
};

/** A D1 items row. */
const Row: React.FC<{ id: string; status: string; glow?: number; note?: string; noteTone?: "red" | "pen" }> = ({ id, status, glow = 0, note, noteTone = "pen" }) => {
  const tone = status === "failed" ? colors.red : status === "delivered" ? colors.pen : colors.inkSoft;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 22,
        height: 42,
        padding: "0 10px",
        borderRadius: 8,
        background: glow > 0 ? `rgba(31,79,193,${0.1 * glow})` : "transparent",
        boxShadow: glow > 0 ? `inset 4px 0 0 rgba(31,79,193,${glow})` : "none",
      }}
    >
      <Mono>{id}</Mono>
      <span
        style={{
          fontFamily: fonts.mono,
          fontSize: type.small,
          fontWeight: 500,
          color: tone,
          border: `2px solid ${tone}`,
          borderRadius: 18,
          padding: "0 12px",
          lineHeight: 1.3,
        }}
      >
        {status}
      </span>
      {note && (
        <span style={{ fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.small, color: noteTone === "red" ? colors.red : colors.pen }}>{note}</span>
      )}
    </div>
  );
};

/** One message chip moving along the lane. */
const Message: React.FC<{ m: Msg }> = ({ m }) => {
  const frame = useCurrentFrame();
  if (frame < m.spawn) return null;
  let x = LANE.x + 14 + (frame - m.spawn) * (m.speed ?? SPEED);
  let o = fadeIn(frame, m.spawn, 8);
  let lost = 0;
  if (m.stopX !== undefined && m.lostAt !== undefined && frame >= m.lostAt) {
    x = m.stopX;
    lost = progress(frame, m.lostAt, 6);
    o *= 1 - progress(frame, m.lostAt + 60, 30);
  }
  const w = ((m.label.length + (m.id ? m.id.length + 1 : 0)) * 15.6 + 32);
  if (x > LANE_END + 20) return null;
  o *= 1 - progress(x + w, LANE_END - 70, 70);
  if (o <= 0) return null;
  const red = lost > 0;
  const pen = m.tone === "pen";
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: LANE_MID,
        transform: "translateY(-50%)",
        width: w,
        opacity: o,
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 10,
          fontFamily: fonts.mono,
          fontSize: type.small,
          padding: "3px 12px",
          borderRadius: 8,
          border: `2px ${red ? "dashed" : "solid"} ${red ? colors.red : pen ? colors.pen : colors.ink}`,
          background: red ? colors.redSoft : pen ? colors.penSoft : colors.card,
          color: red ? colors.red : colors.ink,
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontWeight: 600, color: red ? colors.red : pen ? colors.pen : colors.ink }}>{m.label}</span>
        {m.id && <span style={{ color: red ? colors.red : colors.inkSoft }}>{m.id}</span>}
      </span>
    </div>
  );
};

/** Caption 0: one review spans hours or days; each Worker run is short. */
const Intro: React.FC<{ at: number; opacity: number }> = ({ at, opacity }) => {
  const frame = useCurrentFrame();
  const x0 = 60;
  const x1 = 1668;
  const y = 250;
  const p = progress(frame, at + 10, 50);
  const runs = [0.02, 0.09, 0.17, 0.56, 0.87, 0.94];
  const stops = [
    { t: 0.02, label: "sent" },
    { t: 0.17, label: "on the tablet" },
    { t: 0.56, label: "you write" },
    { t: 0.87, label: "Done" },
  ];
  return (
    <div style={{ position: "absolute", inset: 0, opacity }}>
      <div style={{ position: "absolute", left: x0, top: y - 110, fontFamily: fonts.serif, fontSize: type.body, fontWeight: 600, opacity: fadeIn(frame, at + 6) }}>
        One review
      </div>
      <div style={{ position: "absolute", left: x0 + 230, top: y - 100, display: "flex", alignItems: "center", gap: 10, opacity: fadeIn(frame, at + 22) }}>
        <ClockIcon size={34} color={colors.red} handAngle={p * 720} />
        <span style={{ fontFamily: fonts.hand, fontWeight: 700, fontSize: 44, color: colors.red }}>hours or days</span>
      </div>
      <div style={{ position: "absolute", left: x0, top: y - 6, width: (x1 - x0) * p, height: 12, borderRadius: 6, background: colors.ink }} />
      {stops.map((s) => (
        <div
          key={s.label}
          style={{
            position: "absolute",
            left: x0 + (x1 - x0) * s.t,
            top: y + 18,
            transform: "translateX(-50%)",
            fontFamily: fonts.serif,
            fontSize: type.small,
            color: colors.inkSoft,
            whiteSpace: "nowrap",
            opacity: fadeIn(frame, at + 10 + s.t * 50),
          }}
        >
          {s.label}
        </div>
      ))}
      <div style={{ position: "absolute", left: x0, top: y + 110, fontFamily: fonts.serif, fontSize: type.body, fontWeight: 600, opacity: fadeIn(frame, at + 56) }}>
        Worker runs
      </div>
      {runs.map((t, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: x0 + (x1 - x0) * t - 10,
            top: y + 170,
            width: 24,
            height: 40,
            borderRadius: 5,
            background: colors.pen,
            opacity: fadeIn(frame, at + 62 + i * 5, 8),
          }}
        />
      ))}
      <div style={{ position: "absolute", left: x0 + 260, top: y + 116, fontFamily: fonts.serif, fontStyle: "italic", fontSize: type.label, color: colors.inkSoft, opacity: fadeIn(frame, at + 92) }}>
        short-lived; nothing stays in memory between them
      </div>
    </div>
  );
};

/** Caption 2: attempts with growing gaps, then the dead-letter queue. */
const Retries: React.FC<{ attempts: number[]; dlqAt: number; failedAt: number; opacity: number }> = ({ attempts, dlqAt, failedAt, opacity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const xs = [70, 190, 340, 530, 780, 1110];
  const gaps = ["15 s", "30 s", "60 s", "120 s", "240 s"];
  const y = PANEL_Y + 150;
  return (
    <div style={{ position: "absolute", inset: 0, opacity }}>
      <div style={{ position: "absolute", left: 0, top: PANEL_Y + 6, display: "flex", alignItems: "center", gap: 16 }}>
        <span
          style={{
            fontFamily: fonts.mono,
            fontSize: type.small,
            padding: "3px 12px",
            borderRadius: 8,
            border: `2px solid ${colors.ink}`,
            background: colors.card,
          }}
        >
          <b>interpret</b> <span style={{ color: colors.inkSoft }}>itm_c04e</span>
        </span>
        <Serif size={type.label} color={colors.inkSoft}>
          keeps failing: up to 5 retries, each gap twice as long
        </Serif>
      </div>
      {/* timeline */}
      <div
        style={{
          position: "absolute",
          left: xs[0],
          top: y - 1.5,
          width: (xs[5] - xs[0]) * progress(frame, attempts[0], attempts[5] - attempts[0], (t) => t),
          height: 3,
          background: colors.inkFaint,
        }}
      />
      {xs.map((x, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: x - 24,
            top: y - 24,
            ...appear(frame, fps, attempts[i], { distance: 6 }),
          }}
        >
          <svg width={48} height={48} viewBox="0 0 48 48">
            <circle cx={24} cy={24} r={21} fill={colors.card} stroke={colors.red} strokeWidth={3} />
            <path d="M 16 16 L 32 32 M 32 16 L 16 32" stroke={colors.red} strokeWidth={3.5} strokeLinecap="round" />
          </svg>
        </div>
      ))}
      {xs.map((x, i) => (
        <div
          key={`n${i}`}
          style={{
            position: "absolute",
            left: x,
            top: y + 34,
            transform: "translateX(-50%)",
            fontFamily: fonts.mono,
            fontSize: type.small,
            color: colors.inkSoft,
            opacity: fadeIn(frame, attempts[i] + 4),
          }}
        >
          {i === 0 ? "try" : `#${i}`}
        </div>
      ))}
      {gaps.map((g, i) => (
        <div
          key={g}
          style={{
            position: "absolute",
            left: (xs[i] + xs[i + 1]) / 2,
            top: y - 62,
            transform: "translateX(-50%)",
            fontFamily: fonts.mono,
            fontSize: type.small,
            fontWeight: 600,
            color: colors.ink,
            opacity: fadeIn(frame, attempts[i] + 6),
          }}
        >
          {g}
        </div>
      ))}
      <Connector from={[xs[5] + 34, y]} to={[1290, y]} at={dlqAt - 12} duration={12} width={3} color={colors.red} />
      <At x={1300} y={y - 64} w={428} h={128} at={dlqAt}>
        <div
          style={{
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            borderRadius: 14,
            border: `3px solid ${colors.red}`,
            background: colors.card,
            padding: "14px 22px",
          }}
        >
          <Serif size={32} weight={700} color={colors.red}>
            dead-letter queue
          </Serif>
          <div>
            <Mono color={colors.inkSoft}>inkloop-jobs-dlq</Mono>
          </div>
        </div>
      </At>
      <div
        style={{
          position: "absolute",
          right: 0,
          top: y + 82,
          whiteSpace: "nowrap",
          fontFamily: fonts.serif,
          fontSize: type.small,
          color: colors.red,
          opacity: fadeIn(frame, failedAt),
        }}
      >
        row marked <b>failed</b>, with the error ↑
      </div>
    </div>
  );
};

/** Caption 3: the cron sweep. */
const CronSweep: React.FC<{ cronAt: number; findAt: number; reqAt: number; opacity: number }> = ({ cronAt, findAt, reqAt, opacity }) => {
  const frame = useCurrentFrame();
  const y = PANEL_Y + 40;
  const box = (x: number, w: number, at: number, children: React.ReactNode) => (
    <At x={x} y={y} w={w} h={200} at={at}>
      <div
        style={{
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          borderRadius: 14,
          border: `2.5px solid ${colors.ink}`,
          background: colors.card,
          padding: "18px 24px",
        }}
      >
        {children}
      </div>
    </At>
  );
  return (
    <div style={{ position: "absolute", inset: 0, opacity }}>
      {box(
        0,
        470,
        cronAt - 20,
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <ClockIcon size={46} handAngle={progress(frame, cronAt - 20, 90) * 720} />
            <Serif size={34} weight={700}>
              cron
            </Serif>
            <Mono color={colors.inkSoft}>*/5 * * * *</Mono>
          </div>
          <div style={{ fontFamily: fonts.serif, fontSize: type.label, lineHeight: 1.3, marginTop: 12 }}>every 5 minutes</div>
          <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, marginTop: 4 }}>also polls Dropbox</div>
        </>,
      )}
      <Connector from={[480, y + 100]} to={[560, y + 100]} at={findAt - 12} duration={10} width={3} />
      {box(
        570,
        560,
        findAt,
        <>
          <Serif size={34} weight={700}>
            finds stuck rows
          </Serif>
          <div style={{ fontFamily: fonts.serif, fontSize: type.label, lineHeight: 1.3, marginTop: 12 }}>no progress for 15 min</div>
          <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, marginTop: 4 }}>a pending review: after 25 min</div>
        </>,
      )}
      <Connector from={[1140, y + 100]} to={[1220, y + 100]} at={reqAt - 10} duration={10} width={3} />
      {box(
        1230,
        498,
        reqAt,
        <>
          <Serif size={34} weight={700} color={colors.pen}>
            re-enqueues them
          </Serif>
          <div style={{ fontFamily: fonts.serif, fontSize: type.small, color: colors.inkSoft, marginTop: 12, lineHeight: 1.3 }}>
            re-enqueued 3 times without finishing: abandoned, marked failed
          </div>
        </>,
      )}
    </div>
  );
};

/** Caption 4: the event trail, as inkloop status shows it. */
const Trail: React.FC<{ at: number; opacity: number }> = ({ at, opacity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const events = ["received", "rendered", "cron.requeue", "delivered", "ink.received", "review.started", "reviewed"];
  return (
    <div style={{ position: "absolute", left: 0, top: PANEL_Y + 10, width: 1728, opacity }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 20 }}>
        <span style={{ fontFamily: fonts.mono, fontSize: 30, color: colors.ink }}>
          <span style={{ color: colors.pen }}>$ </span>inkloop status itm_3f9c…
        </span>
        <Serif size={type.small} italic color={colors.inkSoft}>
          the event trail
        </Serif>
      </div>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "nowrap", gap: 10, marginTop: 34 }}>
        {events.map((e, i) => (
          <React.Fragment key={e}>
            {i > 0 && (
              <span style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.inkFaint, opacity: fadeIn(frame, at + 6 + i * 8) }}>→</span>
            )}
            <span
              style={{
                fontFamily: fonts.mono,
                fontSize: type.small,
                padding: "6px 12px",
                borderRadius: 8,
                border: `2px solid ${e === "cron.requeue" ? colors.red : colors.pen}`,
                background: e === "cron.requeue" ? colors.redSoft : colors.penSoft,
                color: e === "cron.requeue" ? colors.red : colors.pen,
                whiteSpace: "nowrap",
                ...appear(frame, fps, at + 6 + i * 8, { distance: 8 }),
              }}
            >
              {e}
            </span>
          </React.Fragment>
        ))}
      </div>
      <div style={{ fontFamily: fonts.serif, fontSize: type.label, color: colors.inkSoft, marginTop: 34, opacity: fadeIn(frame, at + 62) }}>
        Every status transition writes a row to <span style={{ fontFamily: fonts.mono, color: colors.ink }}>events</span>. The lost message shows up as a re-enqueue, not a mystery.
      </div>
    </div>
  );
};
