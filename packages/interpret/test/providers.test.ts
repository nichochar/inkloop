import { describe, expect, it } from "vitest";
import { anthropicProvider } from "../src/providers/anthropic.ts";
import { geminiProvider } from "../src/providers/gemini.ts";
import type { CompleteRequest, FetchLike } from "../src/providers/types.ts";

const schema = { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } };
const req = (model: string, over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  model,
  system: "sys",
  user: [
    { type: "image", png: new Uint8Array([137, 80, 78, 71]), detail: "high" },
    { type: "text", text: "read" },
  ],
  schema,
  maxTokens: 1024,
  reasoning: "minimal",
  ...over,
});

function recordingFetch(respond: () => Response) {
  const seen: { url: string; init: RequestInit; body: any }[] = [];
  const f: FetchLike = async (url, init) => {
    seen.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    return respond();
  };
  return { f, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function message(over: Record<string, unknown>) {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: '{"text":"hi"}' }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...over,
  };
}

describe("anthropic provider (through the SDK, fetch injected)", () => {
  it("sends structured output, low effort, no thinking for Haiku, and the image as base64 PNG", async () => {
    const { f, seen } = recordingFetch(() => json(message({})));
    const res = await anthropicProvider({ apiKey: "k", fetch: f }).complete(req("claude-haiku-5-5"));
    expect(res).toEqual({ ok: true, json: { text: "hi" }, model: "claude-haiku-5-5" });
    const b = seen[0]!.body;
    expect(seen[0]!.url).toContain("/v1/messages");
    expect(b.output_config).toEqual({ effort: "low", format: { type: "json_schema", schema } });
    expect(b.thinking).toEqual({ type: "disabled" });
    expect(b.fallbacks).toBeUndefined();
    expect(b.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
          { type: "text", text: "read" },
        ],
      },
    ]);
    expect(b.system).toBe("sys");
  });

  it("uses between_tools and server-side fallback on Sonnet 5.5, adaptive at reasoning low", async () => {
    const { f, seen } = recordingFetch(() => json(message({ model: "claude-sonnet-5-5" })));
    const p = anthropicProvider({ apiKey: "k", fetch: f });
    await p.complete(req("claude-sonnet-5-5"));
    await p.complete(req("claude-sonnet-5-5", { reasoning: "low" }));
    expect(seen[0]!.body.thinking).toEqual({ type: "between_tools" });
    expect(seen[0]!.body.fallbacks).toBe("default");
    expect(new Headers(seen[0]!.init.headers as HeadersInit).get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(seen[1]!.body.thinking).toEqual({ type: "adaptive" });
  });

  it("reports the model that actually answered after a fallback", async () => {
    const { f } = recordingFetch(() => json(message({ model: "claude-sonnet-5" })));
    const res = await anthropicProvider({ apiKey: "k", fetch: f }).complete(req("claude-sonnet-5-5"));
    expect(res).toMatchObject({ ok: true, model: "claude-sonnet-5" });
  });

  it("maps refusal, max_tokens, bad JSON and HTTP errors to failures", async () => {
    const run = async (r: () => Response) => anthropicProvider({ apiKey: "k", fetch: recordingFetch(r).f }).complete(req("claude-haiku-5-5"));
    expect(await run(() => json(message({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } })))).toEqual({
      ok: false,
      reason: "refusal",
      detail: "cyber",
    });
    expect(await run(() => json(message({ stop_reason: "max_tokens" })))).toMatchObject({ ok: false, reason: "truncated" });
    expect(await run(() => json(message({ content: [{ type: "text", text: '{"text":' }] })))).toMatchObject({ ok: false, reason: "invalid_output" });
    expect(await run(() => json({ type: "error", error: { type: "overloaded_error", message: "x" } }, 529))).toEqual({
      ok: false,
      reason: "api_error",
      detail: "HTTP 529",
    });
  });

  it("ignores thinking blocks and reads only text", async () => {
    const { f } = recordingFetch(() =>
      json(message({ content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: '{"text":"a"}' }] })),
    );
    expect(await anthropicProvider({ apiKey: "k", fetch: f }).complete(req("claude-haiku-5-5"))).toMatchObject({ ok: true, json: { text: "a" } });
  });
});

describe("gemini provider", () => {
  const candidate = (text: string, finishReason = "STOP", extra: object[] = []) => ({
    candidates: [{ content: { parts: [...extra, { text }] }, finishReason }],
  });

  it("sends generateContent with JSON schema, minimal thinking and high media resolution", async () => {
    const { f, seen } = recordingFetch(() => json(candidate('{"text":"hi"}', "STOP", [{ text: "thinking...", thought: true }])));
    const res = await geminiProvider({ apiKey: "g", fetch: f }).complete(req("gemini-3.1-flash-lite"));
    expect(res).toEqual({ ok: true, json: { text: "hi" }, model: "gemini-3.1-flash-lite" });
    const s = seen[0]!;
    expect(s.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent");
    expect((s.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g");
    expect(s.body.generationConfig).toEqual({
      responseMimeType: "application/json",
      responseJsonSchema: schema,
      maxOutputTokens: 1024,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    });
    expect(s.body.contents[0].parts[0]).toEqual({
      inlineData: { mimeType: "image/png", data: "iVBORw==" },
      mediaResolution: { level: "MEDIA_RESOLUTION_HIGH" },
    });
    expect(s.body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
  });

  it("treats safety, recitation and prompt blocks as refusals and MAX_TOKENS as truncation", async () => {
    const run = async (body: unknown, status = 200) => geminiProvider({ apiKey: "g", fetch: recordingFetch(() => json(body, status)).f }).complete(req("gemini-3.1-flash-lite"));
    expect(await run(candidate("", "SAFETY"))).toEqual({ ok: false, reason: "refusal", detail: "SAFETY" });
    expect(await run(candidate("", "RECITATION"))).toEqual({ ok: false, reason: "refusal", detail: "RECITATION" });
    expect(await run({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } })).toEqual({ ok: false, reason: "refusal", detail: "PROHIBITED_CONTENT" });
    expect(await run(candidate('{"text":', "MAX_TOKENS"))).toEqual({ ok: false, reason: "truncated" });
    expect(await run({ error: { code: 429 } }, 429)).toEqual({ ok: false, reason: "api_error", detail: "HTTP 429" });
  });

  it("reports a timeout as a timeout", async () => {
    const f: FetchLike = async () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    expect(await geminiProvider({ apiKey: "g", fetch: f }).complete(req("gemini-3.1-flash-lite"))).toEqual({ ok: false, reason: "timeout" });
  });

  it("retries once without media resolution and thinking level when the API rejects a field", async () => {
    const bodies: any[] = [];
    let n = 0;
    const f: FetchLike = async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return n++ === 0
        ? json({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "mediaResolution" at \'contents[0].parts[0]\': Cannot find field.', status: "INVALID_ARGUMENT" } }, 400)
        : json(candidate('{"text":"hi"}'));
    };
    const res = await geminiProvider({ apiKey: "g", fetch: f }).complete(req("gemini-3.1-flash-lite"));
    expect(res).toEqual({
      ok: true,
      json: { text: "hi" },
      model: "gemini-3.1-flash-lite",
      degraded: "media resolution and thinking level were rejected by the API and left out",
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1].contents[0].parts[0]).toEqual({ inlineData: { mimeType: "image/png", data: "iVBORw==" } });
    expect(bodies[1].generationConfig.thinkingConfig).toBeUndefined();
    expect(bodies[1].generationConfig.responseJsonSchema).toEqual(schema);
  });

  it("does not retry a 400 that is not about a field", async () => {
    let n = 0;
    const f: FetchLike = async () => {
      n++;
      return json({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }, 400);
    };
    expect(await geminiProvider({ apiKey: "g", fetch: f }).complete(req("gemini-3.1-flash-lite"))).toEqual({ ok: false, reason: "api_error", detail: "HTTP 400" });
    expect(n).toBe(1);
  });
});
