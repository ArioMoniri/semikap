import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive the production build served by scripts/serve.mjs,
 * so COOP/COEP headers and the vendored OHIF viewer behave as in production.
 * Run `npm run build` first; `npm run e2e` starts the server itself.
 */
const PORT = Number(process.env.E2E_PORT ?? 5199);

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `PORT=${PORT} HOST=127.0.0.1 node scripts/serve.mjs`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    // Never attach to a server someone else started on this port: parallel
    // worktrees each run their own build. Opt in with E2E_REUSE=1.
    reuseExistingServer: process.env.E2E_REUSE === '1',
    timeout: 30_000,
  },
});
