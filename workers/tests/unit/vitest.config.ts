// Plain Node project: allowlist, crypto, tar, sanitize, signed links, Dropbox
// client (against the in-memory fake), config invariants, mint script.
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  test: { name: "unit", include: ["**/*.test.ts"], environment: "node", testTimeout: 60_000 },
});
