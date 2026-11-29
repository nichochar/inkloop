// Unit and pipeline tests, inside workerd (Miniflare) with real local D1, R2
// and Queues bindings from wrangler.jsonc. Tests drive handlers directly with
// an in-memory queue and fakes (test/support/harness.ts), including a fake
// press; nothing reaches the network.
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: path.join(import.meta.dirname, "wrangler.jsonc") },
      miniflare: {
        bindings: { TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")) },
        // The real inkloop-press is not part of this project; tests inject FakePress.
        serviceBindings: { PRESS: () => new Response("press is faked in tests", { status: 501 }) },
      },
    })),
  ],
  test: { name: "unit", root: import.meta.dirname, include: ["test/**/*.test.ts"], setupFiles: ["test/support/apply-migrations.ts"] },
});
