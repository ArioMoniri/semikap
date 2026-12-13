import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { kitData } from './chart-kit/data';

/**
 * The chart-kit test page (e2e/fixtures/chart-kit/): the kit's primitives
 * inside ChartFrames, in a page of its own.
 *
 * The charts show measurements of a real image, the example CT that comes
 * with the app (see ./chart-kit/data.ts); no number on the page is made up.
 *
 * The page is not part of the app. `npm run build` never sees it, so it adds
 * no route, no chunk and no byte to dist/. The spec builds it here, into its
 * own output folder, and serves it to the browser at /__chart-kit__/ on the
 * test server's origin by answering those requests from that folder.
 *
 * The built page carries the Content-Security-Policy of the app's index.html,
 * copied at build time, so what works here works under the app's policy.
 */

/** The page's module: its folder is the build root, and the built index.html loads it. */
const PAGE = fileURLToPath(new URL('./chart-kit/page.tsx', import.meta.url));
const BASE = '/__chart-kit__/';

/** The policy in the app's index.html. */
export function appCsp(): string {
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(readFileSync('index.html', 'utf8'))?.[1];
  if (!csp) throw new Error('index.html has no Content-Security-Policy');
  return csp;
}

/** Build the page into `outDir` (a few seconds). */
export async function buildChartKitPage(outDir: string): Promise<void> {
  const csp = appCsp();
  await build({
    configFile: false,
    root: dirname(PAGE),
    base: BASE,
    publicDir: false,
    logLevel: 'error',
    // What the page draws: measured from the real example CT, here in Node (./chart-kit/data.ts).
    define: {
      __KIT_DATA__: JSON.stringify({ empty: kitData('empty'), one: kitData('one'), many: kitData('many') }),
    },
    plugins: [
      react(),
      {
        // Puts the app's policy and the page's module into index.html, before Vite reads it.
        name: 'chart-kit-page',
        transformIndexHtml: {
          order: 'pre',
          handler: (html) => ({
            html: html.replace('<!--app-csp-->', `<meta http-equiv="Content-Security-Policy" content="${csp}" />`),
            tags: [{ tag: 'script', attrs: { type: 'module', src: `/${basename(PAGE)}` }, injectTo: 'body' }],
          }),
        },
      },
    ],
    build: { outDir, emptyOutDir: true },
  });
}

/** Answer /__chart-kit__/ requests from the built page, then open it. */
export async function openChartKitPage(
  page: Page,
  outDir: string,
  query: { state?: 'empty' | 'one' | 'many'; theme?: 'light' | 'dark' } = {}
): Promise<void> {
  await page.route(`**${BASE}**`, (route) => {
    const rel = new URL(route.request().url()).pathname.slice(BASE.length) || 'index.html';
    return route.fulfill({ path: join(outDir, rel) });
  });
  const search = new URLSearchParams(query as Record<string, string>).toString();
  await page.goto(`${BASE}${search ? `?${search}` : ''}`);
  await page.evaluate(() => document.fonts.ready);
}
