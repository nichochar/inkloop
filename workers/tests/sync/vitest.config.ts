// inkloop-sync inside workerd (Miniflare): the SyncCoordinator Durable Object with
// real local SQLite/D1/R2. Dropbox is ALWAYS the in-memory fake (deps.fetch),
// and the renderer is a fake unless INKLOOP_RENDER_URL points at a local
// `inkloop serve` (see scripts/integration.mjs).
import fs from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../..");
const realDir = path.resolve(root, "../host/tests/fixtures/real");
const realMark = path.join(realDir, "inkloop-sample-plan.pdf.mark");
const realPdf = path.join(realDir, "inkloop-sample-plan.pdf");
const haveReal = fs.existsSync(realMark) && fs.existsSync(realPdf);

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: path.join(root, "apps/sync/wrangler.toml") },
      miniflare: {
        bindings: {
          // Obvious placeholders: the fake Dropbox only accepts exactly these.
          DROPBOX_APP_KEY: "test-app-key",
          DROPBOX_REFRESH_TOKEN: "test-refresh-token-placeholder",
          DROPBOX_APP_SECRET: "test-app-secret-placeholder",
          INKLOOP_RENDER_URL: process.env.INKLOOP_RENDER_URL ?? "",
          TEST_MIGRATIONS: await readD1Migrations(path.join(root, "schema/d1")),
        },
        // The gitignored real fixture is read IN PLACE (never copied) if present.
        ...(haveReal ? { dataBlobBindings: { REAL_MARK: realMark, REAL_PDF: realPdf } } : {}),
        serviceBindings: { RENDER: () => new Response("render stub", { status: 501 }) },
      },
    })),
  ],
  test: {
    name: "sync",
    include: ["**/*.test.ts"],
    setupFiles: ["../support/apply-migrations.ts"],
    testTimeout: 120_000,
  },
});
