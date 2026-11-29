// inkloop-api inside workerd (Miniflare): real local D1 + R2. The SYNC service
// binding is replaced by a recording fake in each test (no Dropbox anywhere).
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../..");

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: path.join(root, "apps/api/wrangler.toml") },
      miniflare: {
        bindings: {
          FILE_SIGNING_KEY: "test-only-file-signing-key",
          TEST_MIGRATIONS: await readD1Migrations(path.join(root, "schema/d1")),
        },
        // The real inkloop-sync is not part of this project.
        serviceBindings: { SYNC: () => new Response("sync stub", { status: 501 }) },
      },
    })),
  ],
  test: { name: "api", include: ["**/*.test.ts"], setupFiles: ["../support/apply-migrations.ts"] },
});
