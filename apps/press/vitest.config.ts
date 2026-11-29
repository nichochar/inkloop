// Press runs inside workerd (Miniflare) with a local R2 bucket from wrangler.jsonc.
// Fixtures are read in place from packages/render and handed in as bindings.
import path from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const fixtures = path.resolve(import.meta.dirname, "../../packages/render/test/fixtures");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: path.join(import.meta.dirname, "wrangler.jsonc") },
      miniflare: {
        dataBlobBindings: {
          PLAN_MD: path.join(fixtures, "sample-plan.md"),
          QUESTIONNAIRE_MD: path.join(fixtures, "questionnaire.md"),
          ARTICLE_HTML: path.join(fixtures, "article.html"),
          SAMPLE_PDF: path.join(fixtures, "sample.pdf"),
          REVIEW_PLAN_MD: path.join(fixtures, "review-plan.md"),
        },
      },
    }),
  ],
  // The first typeset compiles the Typst WASM; in a busy root `npm test` that alone can pass 10 s.
  test: { include: ["test/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 120_000 },
});
