/**
 * Vitest configuration. v0.7.4 introduces the test runner so we can
 * lock down the public surface of the new on-prem AI loaders before
 * they grow inference runtimes. Same module-resolution as Vite (the
 * build config is symmetric so .tsx imports resolve identically) plus
 * a tightened includeSource pattern so unit tests live under tests/
 * and don't accidentally spawn a dev server.
 *
 * Two groups: the unit tests, then the timing tests (`*.timing.test.ts`),
 * which assert a wall-clock bound and so run on their own, after the rest,
 * not while other test files load every core.
 */
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'], exclude: [...configDefaults.exclude, 'tests/**/*.timing.test.ts'] },
      },
      { extends: true, test: { name: 'timing', include: ['tests/**/*.timing.test.ts'], sequence: { groupOrder: 1 } } },
    ],
  },
});
