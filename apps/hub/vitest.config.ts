import { defineConfig } from "vitest/config";

/** `unit`: hub alone with a fake press. `e2e`: hub bound to the real press Worker. */
export default defineConfig({
  test: { projects: ["./vitest.unit.config.ts", "./vitest.e2e.config.ts"] },
});
