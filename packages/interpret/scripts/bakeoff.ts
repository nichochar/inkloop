/**
 * Handwriting bake-off: run each transcription model over a folder of real
 * crops and score it against what was actually written.
 *
 *   ANTHROPIC_API_KEY=... GEMINI_API_KEY=... node scripts/bakeoff.ts <dir> \
 *     [--truth <dir>/truth.json] [--models claude-haiku-5-5,gemini-3.1-flash-lite] [--out results.json]
 *
 * truth.json maps file names to the typed text, or null for samples written to
 * be illegible: { "a1.png": "only on schema change", "x.png": null }.
 * Models whose key is missing are skipped with a message.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_MODELS } from "@inkloop/core";
import { defaultResolver } from "../src/providers/index.ts";
import { type ModelRef, readHandwriting } from "../src/transcribe.ts";
import { limiter } from "../src/util.ts";
import { type Outcome, type Sample, formatReport, scoreBakeoff } from "./score.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    truth: { type: "string" },
    models: { type: "string" },
    out: { type: "string" },
    concurrency: { type: "string", default: "4" },
  },
});

const dir = positionals[0];
if (!dir) {
  console.error("usage: node scripts/bakeoff.ts <crops dir> [--truth file] [--models a,b] [--out results.json]");
  process.exit(2);
}

const truth = JSON.parse(await readFile(values.truth ?? join(dir, "truth.json"), "utf8")) as Record<string, string | null>;
const modelIds = values.models ? values.models.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_MODELS.transcribers;
const resolve = defaultResolver({
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  geminiApiKey: process.env.GEMINI_API_KEY,
  transcribers: modelIds,
  structure: "",
});
const models: ModelRef[] = modelIds.flatMap((id) => {
  const provider = resolve(id);
  if (!provider) console.error(`skipping ${id}: no API key for its vendor (or unknown vendor)`);
  return provider ? [{ id, provider }] : [];
});
if (models.length === 0) {
  console.error("no models to run");
  process.exit(1);
}

const run = limiter(Number(values.concurrency) || 4);
const files = Object.keys(truth).sort();
let done = 0;
const samples: Sample[] = await Promise.all(
  files.map(async (file): Promise<Sample> => {
    const png = new Uint8Array(await readFile(join(dir, file)));
    const outcomes: Record<string, Outcome> = {};
    await Promise.all(
      models.map(async (m) => {
        const res = await run(() => readHandwriting(m, png));
        outcomes[m.id] = !res.ok
          ? { kind: "failed", reason: res.reason }
          : res.value.text === null
            ? { kind: "null" }
            : { kind: "text", text: res.value.text };
      }),
    );
    done++;
    process.stderr.write(`\r${done}/${files.length}`);
    return { file, truth: truth[file] ?? null, outcomes };
  }),
);
process.stderr.write("\n");

console.log(formatReport(scoreBakeoff(samples, models.map((m) => m.id))));
if (values.out) {
  await writeFile(values.out, JSON.stringify(samples, null, 2));
  console.log(`\nper-sample outputs written to ${values.out}`);
}
