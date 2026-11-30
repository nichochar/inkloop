#!/usr/bin/env node
/**
 * Render one or more stills to out/stills/.
 *
 *   npm run still -- 450                 # frame 450 of the full video (Explainer)
 *   npm run still -- S05 30,200,600      # frames of a single-scene composition
 *   npm run still -- S05 2s,10s,end      # seconds, or "end" (last frame)
 *
 * Output: out/stills/<comp>-<frame>.png
 */
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: npm run still -- [compId] frame[,frame...]");
  process.exit(1);
}
const isFrameList = (s) => /^[\d.,send]+$/.test(s) && !/^S\d/.test(s);
const comp = args.length >= 2 || !isFrameList(args[0]) ? args[0] : "Explainer";
const frameArg = args.length >= 2 ? args[1] : isFrameList(args[0]) ? args[0] : "0";

const serveUrl = await bundle({ entryPoint: path.join(root, "src/index.ts"), publicDir: path.join(root, "public") });
const composition = await selectComposition({ serveUrl, id: comp });
const outDir = path.join(root, "out/stills");
fs.mkdirSync(outDir, { recursive: true });

const frames = frameArg.split(",").map((f) => {
  if (f === "end") return composition.durationInFrames - 1;
  if (f.endsWith("s")) return Math.round(parseFloat(f) * composition.fps);
  return parseInt(f, 10);
});

for (const frame of frames) {
  const f = Math.min(Math.max(0, frame), composition.durationInFrames - 1);
  const output = path.join(outDir, `${comp}-${f}.png`);
  await renderStill({ composition, serveUrl, output, frame: f });
  console.log(output);
}
