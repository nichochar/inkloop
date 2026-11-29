import { describe, expect, it } from "vitest";
import { NO_ANSWER_SOURCE, combineReadings, readingKey, transcribeImage, type ModelRef } from "../src/transcribe.ts";
import type { CompleteResult } from "../src/providers/types.ts";
import { fakeProvider, ok, type Call } from "./fixtures.ts";
import { limiter } from "../src/util.ts";

const run = limiter(4);
const png = new Uint8Array([1, 2, 3]);

function model(id: string, answers: CompleteResult[], calls: Call[] = []): ModelRef {
  let i = 0;
  return { id, provider: fakeProvider(() => answers[Math.min(i++, answers.length - 1)]!, calls) };
}
const reading = (text: string | null, alternatives: string[] = []) => ({ text, alternatives });

describe("readingKey", () => {
  it("ignores case, spacing, curly quotes and trailing punctuation only", () => {
    expect(readingKey("Only on  schema change.")).toBe(readingKey("only on schema change"));
    expect(readingKey("it’s fine")).toBe(readingKey("it's fine"));
    expect(readingKey("get_user")).not.toBe(readingKey("getUser"));
    expect(readingKey(null)).not.toBe(readingKey("null"));
  });
});

describe("combineReadings", () => {
  it("two agreeing models give high confidence", async () => {
    const t = await combineReadings(
      [
        { model: "claude-haiku-5-5", ...reading("Only on schema change", ["Only on scheme change"]) },
        { model: "gemini-3.1-flash-lite", ...reading("only on schema change.") },
      ],
      undefined,
    );
    expect(t).toEqual({ text: "Only on schema change", confidence: "high", source: "models:agree", alternatives: ["Only on scheme change"] });
  });

  it("a disagreement goes to the tiebreak, stays medium and keeps the losing reading", async () => {
    let shown: (string | null)[] = [];
    const t = await combineReadings(
      [
        { model: "a", ...reading("use get_usr here") },
        { model: "b", ...reading("use get_user here") },
      ],
      async (rs) => {
        shown = rs.map((r) => r.text);
        return { text: "use get_usr here", model: "claude-sonnet-5-5" };
      },
    );
    expect(shown).toEqual(["use get_usr here", "use get_user here"]);
    expect(t).toEqual({ text: "use get_usr here", confidence: "medium", source: "models:tiebreak", alternatives: ["use get_user here"] });
  });

  it("without a tiebreak a disagreement is low confidence", async () => {
    const t = await combineReadings([{ model: "a", ...reading("ship it") }, { model: "b", ...reading("skip it") }], undefined);
    expect(t).toMatchObject({ text: "ship it", confidence: "low", source: "models:disagree", alternatives: ["skip it"] });
  });

  it("one model alone is medium at best and says which model", async () => {
    expect(await combineReadings([{ model: "claude-haiku-5-5", ...reading("ok") }], undefined)).toEqual({
      text: "ok",
      confidence: "medium",
      source: "model:claude-haiku-5-5",
      alternatives: [],
    });
    expect((await combineReadings([{ model: "m", ...reading(null) }], undefined)).confidence).toBe("low");
  });

  it("no answers at all is null and low, never an empty note", async () => {
    expect(await combineReadings([], undefined)).toEqual({ text: null, confidence: "low", source: NO_ANSWER_SOURCE, alternatives: [] });
  });

  it("two models agreeing that it is unreadable is a confident null", async () => {
    const t = await combineReadings([{ model: "a", ...reading(null) }, { model: "b", ...reading(null) }], undefined);
    expect(t).toMatchObject({ text: null, confidence: "high", source: "models:agree" });
  });
});

describe("transcribeImage", () => {
  const answer = (text: string | null, alternatives: string[] = []) => ok({ text, alternatives }, "x");

  it("asks every transcriber literally, with minimal reasoning and a high-resolution image", async () => {
    const calls: Call[] = [];
    await transcribeImage(png, { transcribers: [model("claude-haiku-5-5", [answer("x")], calls)] }, run);
    expect(calls[0]!.role).toBe("transcribe");
    expect(calls[0]!.req.reasoning).toBe("minimal");
    expect(calls[0]!.req.user[0]).toMatchObject({ type: "image", detail: "high" });
  });

  it("retries a refusal once; a second refusal means that model has no answer", async () => {
    const callsA: Call[] = [];
    const a = model("claude-haiku-5-5", [{ ok: false, reason: "refusal" }], callsA);
    const b = { id: "gemini-3.1-flash-lite", provider: fakeProvider(() => ok({ text: "approve", alternatives: [] }, "gemini-3.1-flash-lite")) };
    const t = await transcribeImage(png, { transcribers: [a, b] }, run);
    expect(callsA).toHaveLength(2);
    expect(t).toEqual({ text: "approve", confidence: "medium", source: "model:gemini-3.1-flash-lite", alternatives: [] });
  });

  it("a truncated answer that succeeds on retry counts", async () => {
    const a = { id: "a", provider: (() => { let n = 0; return fakeProvider(() => (n++ ? ok({ text: "fine", alternatives: [] }, "a") : { ok: false, reason: "truncated" })); })() };
    const b = { id: "b", provider: fakeProvider(() => ok({ text: "Fine", alternatives: [] }, "b")) };
    expect((await transcribeImage(png, { transcribers: [a, b] }, run)).confidence).toBe("high");
  });

  it("every model failing gives null, low, and says the models gave no answer", async () => {
    const t = await transcribeImage(
      png,
      { transcribers: [model("a", [{ ok: false, reason: "timeout" }]), model("b", [{ ok: false, reason: "truncated" }])] },
      run,
    );
    expect(t).toEqual({ text: null, confidence: "low", source: NO_ANSWER_SOURCE, alternatives: [] });
  });

  it("treats an empty string as unreadable, not as an empty note", async () => {
    const t = await transcribeImage(png, { transcribers: [model("a", [answer("  ")])] }, run);
    expect(t.text).toBeNull();
  });

  it("asks the tiebreak with the image and both readings", async () => {
    const calls: Call[] = [];
    const tiebreak = { id: "claude-sonnet-5-5", provider: fakeProvider(() => ok({ text: "skip it" }, "claude-sonnet-5-5"), calls) };
    const t = await transcribeImage(
      png,
      { transcribers: [model("a", [ok({ text: "ship it", alternatives: [] }, "a")]), model("b", [ok({ text: "skip it", alternatives: [] }, "b")])], tiebreak },
      run,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe("tiebreak");
    const text = calls[0]!.req.user.find((p) => p.type === "text");
    expect(text && text.type === "text" ? text.text : "").toContain('Reading A: "ship it"');
    expect(t).toMatchObject({ text: "skip it", confidence: "medium", source: "models:tiebreak", alternatives: ["ship it"] });
  });

  it("a failed tiebreak falls back to the preferred reading at low confidence", async () => {
    const tiebreak = { id: "t", provider: fakeProvider(() => ({ ok: false, reason: "api_error" })) };
    const t = await transcribeImage(
      png,
      { transcribers: [model("a", [ok({ text: "ship it", alternatives: [] }, "a")]), model("b", [ok({ text: "skip it", alternatives: [] }, "b")])], tiebreak },
      run,
    );
    expect(t).toMatchObject({ text: "ship it", confidence: "low", source: "models:disagree" });
  });
});
