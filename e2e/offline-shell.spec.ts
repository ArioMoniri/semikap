import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * The offline shell (#163): the service worker's precache holds the Inter
 * font files, so Home keeps its typeface offline, and none of the `.br` /
 * `.gz` copies the build writes for the server (the precache would double).
 * Every file is served compressed where the browser accepts it.
 */

async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
      timeout: 60_000,
    })
    .toBe(true);
}

/** The paths in the service worker's precache. */
const precached = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) {
      if (!name.includes('precache')) continue;
      for (const req of await (await caches.open(name)).keys()) out.push(new URL(req.url).pathname);
    }
    return out;
  });

test('the precache holds the fonts and no compressed copies; Home keeps its typeface offline', async ({ page, context }) => {
  // Text of the latin subset, the one Home uses; the font loads on first use.
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  await serviceWorkerInControl(page);
  await expect.poll(async () => (await precached(page)).filter((p) => p.endsWith('.woff2')).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const paths = await precached(page);
  expect(paths.filter((p) => /\/inter-latin-wght-normal-[\w-]+\.woff2$/.test(p))).toHaveLength(1);
  expect(paths.filter((p) => /\.(br|gz)$/.test(p) && !/\.nii-[\w-]+\.gz$/.test(p))).toEqual([]);

  const outside: string[] = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) outside.push(r.url());
  });
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('16px "Inter Variable"', 'Home'))))
      .toBe(true);
    const loaded = await page.evaluate(() => {
      let n = 0;
      document.fonts.forEach((f) => {
        if (f.family.includes('Inter') && f.status === 'loaded') n++;
      });
      return n;
    });
    expect(loaded).toBeGreaterThan(0);
  } finally {
    await context.setOffline(false);
  }
  expect(outside).toEqual([]);
});

test('the shell is served compressed', async ({ page }) => {
  const responses: { path: string; encoding: string | undefined; vary: string | undefined }[] = [];
  // Read at once (not awaited): a listener still waiting when the test ends fails it.
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (/\.(js|css|html)$|^\/$/.test(path) && !path.startsWith('/ohif/')) {
      const h = r.headers();
      responses.push({ path, encoding: h['content-encoding'], vary: h.vary });
    }
  });
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  const src = await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[type="module"][src]')!.src);
  const entry = responses.find((r) => r.path === new URL(src).pathname);
  expect(entry?.encoding, 'the entry chunk').toBe('br');
  expect(entry?.vary).toBe('Accept-Encoding');
  expect(responses.find((r) => r.path === '/')?.encoding, 'the page').toBe('br');
});

test('the built manifest has a maskable icon, and the worker precaches each launcher icon once', () => {
  const manifest = JSON.parse(readFileSync('dist/manifest.webmanifest', 'utf8')) as {
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  const maskable = manifest.icons.filter((i) => i.purpose === 'maskable');
  expect(maskable.map((i) => [i.src, i.sizes])).toEqual([['pwa-maskable-512x512.png', '512x512']]);
  expect(manifest.icons.filter((i) => (i.purpose ?? 'any') === 'any').map((i) => i.src)).toEqual([
    'favicon.svg',
    'pwa-192x192.png',
    'pwa-512x512.png',
  ]);
  const sw = readFileSync('dist/sw.js', 'utf8');
  for (const f of ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png']) {
    expect(sw.split(`url:"${f}"`).length - 1, f).toBe(1);
  }
});
