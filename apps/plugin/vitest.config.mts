import {defineConfig} from 'vitest/config';

// Only the platform-free core is unit-tested; src/device and the UI need the tablet.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
