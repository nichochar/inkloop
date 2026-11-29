import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["tests/unit/vitest.config.ts", "tests/api/vitest.config.ts", "tests/sync/vitest.config.ts"],
  },
});
