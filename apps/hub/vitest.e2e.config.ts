// End to end: the real hub code bound to the REAL press Worker (Typst WASM,
// .mark parsing, ink analysis) over its service binding, both in workerd with
// one shared local R2 bucket and local D1. Press is bundled with wrangler's
// dry run and loaded as an auxiliary worker named like the binding's target.
// Dropbox, the web, GitHub/Notion and the model providers stay fakes.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const here = import.meta.dirname;
const pressDir = path.resolve(here, "../press");
const pressOut = path.join(here, ".wrangler/e2e-press");
const fixtures = path.resolve(here, "../../packages/render/test/fixtures");

/** Bundle press (seconds) and list its modules: the entry first, then the Typst WASM. */
function buildPress(): { type: "ESModule" | "CompiledWasm"; path: string }[] {
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", pressOut], {
    cwd: pressDir,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  const wasm = readdirSync(pressOut).filter((f) => f.endsWith(".wasm"));
  return [
    { type: "ESModule", path: path.join(pressOut, "index.js") },
    ...wasm.map((f) => ({ type: "CompiledWasm" as const, path: path.join(pressOut, f) })),
  ];
}

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const pressModules = buildPress();
      return {
        wrangler: { configPath: path.join(here, "wrangler.jsonc") },
        miniflare: {
          bindings: { TEST_MIGRATIONS: await readD1Migrations(path.join(here, "migrations")) },
          dataBlobBindings: {
            REVIEW_PLAN_MD: path.join(fixtures, "review-plan.md"),
            SAMPLE_PDF: path.join(fixtures, "sample.pdf"),
            ARTICLE_HTML: path.join(fixtures, "article.html"),
          },
          workers: [
            {
              name: "inkloop-press",
              modules: pressModules,
              modulesRoot: pressOut,
              compatibilityDate: "2026-11-27",
              r2Buckets: { ARTIFACTS: "inkloop-artifacts" },
            },
          ],
        },
      };
    }),
  ],
  test: {
    name: "e2e",
    root: here,
    include: ["e2e/**/*.test.ts"],
    setupFiles: ["test/support/apply-migrations.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
