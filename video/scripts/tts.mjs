// Generates the voiceover with ElevenLabs for both cuts: one mp3 per caption in
// public/audio/<key>.mp3, and src/narration.durations.json mapping a caption's
// key (hash of its on-screen text, see src/voice.ts) to its file and length.
// Short cut: lines from src/narration.ts. Long cut: the captions written in
// src/scenes-long/*.tsx.
//
//   ELEVENLABS_API_KEY=... npm run tts            # only lines whose text changed
//   ELEVENLABS_API_KEY=... npm run tts -- --force # everything
//
// The key is read from the environment only; it is never written anywhere.
// Voice and speed: ELEVENLABS_VOICE_ID / TTS_SPEED override the defaults below.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const KEY = process.env.ELEVENLABS_API_KEY;
if (!KEY) {
  console.error("Set ELEVENLABS_API_KEY in the environment.");
  process.exit(2);
}
const VOICE = process.env.ELEVENLABS_VOICE_ID ?? "onwK4e9ZLuTAKqWW03F9"; // Daniel: steady, British, informative
const MODEL = "eleven_multilingual_v2";
const SPEED = Number(process.env.TTS_SPEED ?? 1.15);
const force = process.argv.includes("--force");

const root = new URL("..", import.meta.url);
const { NARRATION } = await import(new URL("src/narration.ts", root).href);
const { captionKey, spoken } = await import(new URL("src/voice.ts", root).href);
const audioDir = new URL("public/audio/", root);
mkdirSync(audioDir, { recursive: true });
const manifestUrl = new URL("src/narration.durations.json", root);
const manifest = existsSync(manifestUrl) ? JSON.parse(readFileSync(manifestUrl, "utf8")) : {};

// Groups of consecutive lines: [{ show, say }].
const groups = Object.values(NARRATION).map((ls) => ls.map((show) => ({ show, say: spoken(show) })));
const longDir = new URL("src/scenes-long/", root);
for (const f of readdirSync(longDir).filter((f) => /^S\d\d.*\.tsx$/.test(f)).sort()) {
  const src = readFileSync(new URL(f, longDir), "utf8");
  const a = src.indexOf("buildCaptions(");
  if (a < 0) continue;
  const b = src.indexOf("\n]", a);
  const block = src.slice(a, b < 0 ? src.indexOf(");", a) : b);
  const texts = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(m[0]));
  groups.push(texts.map((show) => ({ show, say: spoken(show) })));
}

const seconds = (path) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]).toString().trim());

let made = 0;
const live = new Set();
for (const lines of groups) {
  for (let i = 0; i < lines.length; i++) {
    const key = captionKey(lines[i].show);
    const text = lines[i].say;
    const hash = createHash("sha256").update(`${VOICE}|${MODEL}|${SPEED}|${text}`).digest("hex").slice(0, 16);
    const name = `${key}.mp3`;
    const file = new URL(name, audioDir);
    live.add(key);
    if (!force && manifest[key]?.hash === hash && existsSync(file)) continue;
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        model_id: MODEL,
        voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: SPEED },
        // Neighbouring lines keep the intonation continuous across files.
        previous_text: lines[i - 1]?.say,
        next_text: lines[i + 1]?.say,
      }),
    });
    if (!res.ok) {
      console.error(`${key}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      process.exit(1);
    }
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    manifest[key] = { hash, file: name, seconds: seconds(file.pathname), text: lines[i].show };
    made++;
    console.log(`${manifest[key].seconds.toFixed(2).padStart(6)} s  ${lines[i].show.slice(0, 70)}`);
    writeFileSync(manifestUrl, JSON.stringify(manifest, null, 1) + "\n");
  }
}
for (const k of Object.keys(manifest)) if (!live.has(k)) delete manifest[k];
writeFileSync(manifestUrl, JSON.stringify(manifest, null, 1) + "\n");
const total = Object.values(manifest).reduce((n, m) => n + m.seconds, 0);
console.log(`${made} generated; ${Object.keys(manifest).length} captions, ${total.toFixed(1)} s of speech in total`);
