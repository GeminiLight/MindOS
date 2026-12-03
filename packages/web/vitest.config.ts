import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts', '__tests__/**/*.test.tsx', '__tests__/**/*.test.js'],
    // The first file gives every worker a temporary HOME (never the real ~/.mindos).
    setupFiles: ['../../scripts/test-isolated-home.mjs', '__tests__/setup.ts'],
    testTimeout: 20000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
});
