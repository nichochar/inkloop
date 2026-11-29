import { toBase64 } from "./base64.ts";
import type { CompleteRequest, CompleteResult, FetchLike, Provider } from "./types.ts";

/**
 * Google Gemini over REST `models/{id}:generateContent`. Google now calls this
 * endpoint legacy in favour of the Interactions API, but it remains fully
 * supported and, unlike Interactions, documents its finish reasons (safety,
 * recitation, blocklist...), which is what lets a declined crop count as "no
 * answer" rather than an empty note.
 */

/** Google's wording for a request field it does not know or will not accept. */
const REJECTED_FIELD = /Unknown name|Cannot find field|Invalid JSON payload|Invalid value at|media_?resolution|thinking_?(config|level)/i;

export interface GeminiProviderOptions {
  apiKey: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  baseUrl?: string;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
}

interface GeminiResponse {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  modelVersion?: string;
}

export function geminiProvider(opts: GeminiProviderOptions): Provider {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const base = opts.baseUrl ?? "https://generativelanguage.googleapis.com";

  return {
    async complete(req: CompleteRequest): Promise<CompleteResult> {
      const send = async (tuned: boolean): Promise<Response | CompleteResult> => {
        const parts = req.user.map((p) =>
          p.type === "text"
            ? { text: p.text }
            : {
                inlineData: { mimeType: "image/png", data: toBase64(p.png) },
                // Per-part resolution: a crop otherwise gets the same token budget as a full page.
                ...(tuned && p.detail === "high" ? { mediaResolution: { level: "MEDIA_RESOLUTION_HIGH" } } : {}),
              },
        );
        const body = {
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: req.schema,
            maxOutputTokens: req.maxTokens,
            // Gemini 3 cannot switch thinking off; MINIMAL is "near-off".
            ...(tuned ? { thinkingConfig: { thinkingLevel: req.reasoning === "minimal" ? "MINIMAL" : "LOW" } } : {}),
          },
        };
        try {
          return await doFetch(`${base}/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
          });
        } catch (err) {
          const name = err instanceof Error ? err.name : "";
          if (name === "TimeoutError" || name === "AbortError") return { ok: false, reason: "timeout" };
          return { ok: false, reason: "api_error", detail: name || "network" };
        }
      };

      let degraded: string | undefined;
      let res = await send(true);
      if (!(res instanceof Response)) return res;
      if (res.status === 400 && REJECTED_FIELD.test(await res.clone().text())) {
        // A wrong optional field must cost quality, not the model: ask again with only the required fields.
        degraded = "media resolution and thinking level were rejected by the API and left out";
        res = await send(false);
        if (!(res instanceof Response)) return res;
      }
      if (!res.ok) return { ok: false, reason: "api_error", detail: `HTTP ${res.status}` };

      let data: GeminiResponse;
      try {
        data = (await res.json()) as GeminiResponse;
      } catch {
        return { ok: false, reason: "api_error", detail: "response body not JSON" };
      }
      if (data.promptFeedback?.blockReason) {
        return { ok: false, reason: "refusal", detail: data.promptFeedback.blockReason };
      }
      const cand = data.candidates?.[0];
      if (!cand) return { ok: false, reason: "invalid_output", detail: "no candidate" };
      if (cand.finishReason === "MAX_TOKENS") return { ok: false, reason: "truncated" };
      if (cand.finishReason !== "STOP") {
        // SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII, IMAGE_*, LANGUAGE, OTHER...
        return { ok: false, reason: "refusal", detail: cand.finishReason ?? "no finish reason" };
      }
      const text = (cand.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
      try {
        return { ok: true, json: JSON.parse(text), model: req.model, ...(degraded ? { degraded } : {}) };
      } catch {
        return { ok: false, reason: "invalid_output", detail: "not JSON" };
      }
    },
  };
}
