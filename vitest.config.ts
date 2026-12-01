import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/ui/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      include: ['src/renderer/src/**/*.{ts,tsx}'],
      // main.tsx mounts the root/theme; real Electron tests cover that entry point.
      exclude: ['src/renderer/src/main.tsx', '**/*.d.ts'],
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: 'coverage/ui',
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 85 },
    },
  },
});
