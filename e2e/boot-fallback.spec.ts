import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Issue #185: a release that fails while its modules load, before
 * src/main.tsx runs, showed a blank page: no error screen, no "Reload app",
 * and a newer, fixed release waited until every tab was closed.
 *
 * public/boot-fallback.js (a classic script, allowed by `script-src 'self'`)
 * now shows a plain message with "Reload app" instead, and lets a newer
 * version the service worker finds take over.
 *
 * Releases are published the way a deploy does it: the same origin starts
 * answering with other files. A small proxy in front of the build serves
 *   0: the build as it is (a working release),
 *   1: a broken release: its entry chunk has a new name and throws at the
 *      top level (or is missing), and its service worker lists that name,
 *   2: the working build again, as a newer release (new index.html revision).
 */

let server: Server;
let origin = '';
let release = 0;
let broken: 'throws' | 'missing' = 'throws';
/** The releases whose entry chunk is broken. */
let brokenReleases = new Set([1]);
/** Every request for sw.js publishes a newer release (a deploy loop, all broken). */
let churn = false;
let entry = ''; // /assets/index-<hash>.js of the build

const brokenEntry = (r = release) => entry.replace(/\.js$/, `-r${r}.js`);

test.beforeAll(async ({ baseURL }) => {
  const html = await (await fetch(`${baseURL}/index.html`)).text();
  entry = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? '';
  expect(entry).toMatch(/^\/assets\/index-[\w-]+\.js$/);
  server = createServer((req, res) => {
    void (async () => {
      try {
        const url = req.url ?? '/';
        const path = url.split('?')[0];
        if (churn && path === '/sw.js') {
          release++;
          brokenReleases.add(release);
        }
        if (brokenReleases.has(release) && path === brokenEntry()) {
          if (broken === 'missing') {
            res.writeHead(404);
            res.end('Not found');
          } else {
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
            res.end("throw new Error('This release is broken');\n");
          }
          return;
        }
        const upstream = await fetch(`${baseURL}${url}`);
        const headers: Record<string, string> = {};
        upstream.headers.forEach((v, k) => {
          if (k !== 'content-encoding' && k !== 'content-length' && k !== 'transfer-encoding') headers[k] = v;
        });
        let body = Buffer.from(await upstream.arrayBuffer());
        const isHtml = (headers['content-type'] ?? '').startsWith('text/html');
        if (brokenReleases.has(release) && isHtml) {
          body = Buffer.from(body.toString('utf8').replace(entry, brokenEntry()));
        }
        if (release > 0 && path === '/sw.js') {
          let text = body.toString('utf8');
          if (brokenReleases.has(release)) text = text.replace(`"${entry.slice(1)}"`, `"${brokenEntry().slice(1)}"`);
          text = text.replace(/\{url:"index\.html",revision:"[^"]*"\}/, `{url:"index.html",revision:"release-${release}"}`);
          body = Buffer.from(`${text}\n// release ${release}\n`);
        }
        res.writeHead(upstream.status, headers);
        res.end(body);
      } catch (e) {
        res.writeHead(502);
        res.end(String(e));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.beforeEach(() => {
  churn = false;
  brokenReleases = new Set([1]);
  broken = 'throws';
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/**
 * A context with the service worker. The viewer (always mounted, under Home too) is kept from
 * loading: its 18 MB download through the worker delays the next version's activation until it
 * has finished, which under load (2 workers) outlasted the test. These tests are about the shell.
 */
async function swContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'allow' });
  await context.route(/\/ohif\//, (route) => route.abort());
  return context;
}

/**
 * Let the waiting version take over, as "Reload now" does. Asked again until it has: a single
 * message could be missed while the worker was still settling, and waiting for one
 * controllerchange event then hung the test (seen once with 2 workers).
 */
async function takeOver(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const r = await navigator.serviceWorker.getRegistration();
          if (r?.waiting) {
            r.waiting.postMessage({ type: 'SKIP_WAITING' });
            return false;
          }
          return r?.active?.state === 'activated';
        }),
      { timeout: 60_000, intervals: [250, 500, 1_000] }
    )
    .toBe(true);
}

const fallback = (page: Page) => page.getByRole('alert').filter({ hasText: 'TAMIAS did not start' });
const home = (page: Page) => page.getByRole('main', { name: 'Home' });
const rootEmpty = (page: Page) => page.evaluate(() => !document.getElementById('root')?.firstChild);

for (const kind of ['throws', 'missing'] as const) {
  test(`a release whose entry chunk ${kind === 'throws' ? 'throws at the top level' : 'is missing'}: a message and "Reload app", not a blank page`, async ({
    browser,
  }) => {
    release = 1;
    broken = kind;
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    let documents = 0;
    page.on('request', (r) => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++;
    });
    await page.goto(`${origin}/#/home`);
    await expect(fallback(page)).toBeVisible({ timeout: 15_000 });
    await expect(fallback(page)).toContainText('This version of the app failed to load.');
    const reload = page.getByRole('button', { name: 'Reload app' });
    await expect(reload).toBeFocused();
    expect(await rootEmpty(page)).toBe(true);
    // Nothing newer exists: no reload on its own.
    await page.waitForTimeout(3_000);
    expect(documents).toBe(1);

    // Still broken: "Reload app" reloads once, and the page says so again (no loop).
    await reload.click();
    await expect.poll(() => documents).toBe(2);
    await expect(fallback(page)).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(3_000);
    expect(documents).toBe(2);

    // A fixed release is published: "Reload app" gets it.
    release = 2;
    await page.getByRole('button', { name: 'Reload app' }).click();
    await expect(home(page)).toBeVisible({ timeout: 30_000 });
    await expect(fallback(page)).toBeHidden();
    await context.close();
  });
}

test('a broken release the service worker serves is replaced by a newer one through "Reload app"', async ({ browser }) => {
  test.setTimeout(180_000);
  release = 0;
  broken = 'throws';
  const context = await swContext(browser);
  const page = await context.newPage();
  const controlled = () =>
    page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)).catch(() => false);
  await page.goto(`${origin}/#/home`);
  await expect(home(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(controlled, { timeout: 60_000 }).toBe(true);

  // The broken release is published and installed, and a person lets it take over (as "Reload now" does).
  release = 1;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)), { timeout: 60_000 })
    .toBe(true);
  await takeOver(page);
  await page.reload();
  // The broken release runs from the service worker's cache: before #185 a blank page with no way out.
  await expect(fallback(page)).toBeVisible({ timeout: 15_000 });
  expect(await rootEmpty(page)).toBe(true);
  await expect(page.getByRole('button', { name: 'Reload app' })).toBeFocused();

  // A fixed release is published. "Reload app" finds it, lets it take over and reloads onto it.
  release = 2;
  await page.getByRole('button', { name: 'Reload app' }).click();
  await expect(home(page)).toBeVisible({ timeout: 60_000 });
  await expect(fallback(page)).toBeHidden();
  const sw = await page.evaluate(() => fetch('/sw.js').then((r) => r.text()));
  expect(sw).toContain('// release 2');
  await context.close();
});

test('a newer release already waiting takes over on its own, once, when the release on screen fails to start', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  release = 0;
  broken = 'throws';
  const context = await swContext(browser);
  const page = await context.newPage();
  await page.goto(`${origin}/#/home`);
  await expect(home(page)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  release = 1;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)), { timeout: 60_000 })
    .toBe(true);
  await takeOver(page);
  // The fixed release is out before the page loads the broken one: the page reloads onto it by itself.
  release = 2;
  await page.reload();
  await expect(home(page)).toBeVisible({ timeout: 60_000 });
  await expect(fallback(page)).toBeHidden();
  await context.close();
});

test('a slow but healthy start is never replaced: the message does not come, or goes when the app mounts', async ({
  browser,
}) => {
  release = 0;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  // The app's entry module takes long to arrive (a slow link).
  let releaseEntry: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => (releaseEntry = resolve));
  await page.route(`${origin}${entry}`, async (route) => {
    await arrived;
    await route.continue();
  });
  await page.clock.install();
  await page.goto(`${origin}/#/home`, { waitUntil: 'commit' });
  await expect(page.locator('#boot-fallback')).toBeAttached();
  // Longer than the bound while the entry is still downloading: not a failed start.
  await page.clock.fastForward(31_000);
  await page.waitForTimeout(500);
  await expect(fallback(page)).toBeHidden();
  // An error from someone else's script (an extension) before the app mounted is not the app failing.
  await page.evaluate(() =>
    window.dispatchEvent(new ErrorEvent('error', { message: 'x', filename: 'chrome-extension://abc/content.js' }))
  );
  await page.clock.fastForward(1_500);
  await page.waitForTimeout(300);
  await expect(fallback(page)).toBeHidden();
  // One of the app's own scripts reports a non-fatal error meanwhile; the message may show...
  await page.evaluate(() =>
    window.dispatchEvent(new ErrorEvent('error', { message: 'x', filename: `${location.origin}/assets/other-chunk.js` }))
  );
  await page.clock.fastForward(1_500);
  await expect(fallback(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload app' })).toBeFocused();
  // ...and goes once the app mounts: no message under the working app, focus back, flag cleared.
  releaseEntry();
  await expect(home(page)).toBeVisible({ timeout: 30_000 });
  await expect(fallback(page)).toBeHidden();
  expect(await page.evaluate(() => document.activeElement?.id ?? '')).not.toBe('boot-fallback-reload');
  expect(await page.evaluate(() => sessionStorage.getItem('tamias.bootAutoReload'))).toBeNull();
  // An error from someone else's script (an extension) is not the app failing.
  await page.evaluate(() =>
    window.dispatchEvent(new ErrorEvent('error', { message: 'x', filename: 'chrome-extension://abc/content.js' }))
  );
  await page.clock.fastForward(60_000);
  await expect(fallback(page)).toBeHidden();
  await context.close();
});

test('an entry download that hangs still ends: the message comes 3 minutes after the page started', async ({ browser }) => {
  release = 0;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.route(`${origin}${entry}`, () => undefined /* never answered */);
  await page.clock.install();
  await page.goto(`${origin}/#/home`, { waitUntil: 'commit' });
  await expect(page.locator('#boot-fallback')).toBeAttached();
  await page.clock.fastForward(170_000);
  await page.waitForTimeout(300);
  await expect(fallback(page)).toBeHidden();
  await page.clock.fastForward(11_000);
  await expect(fallback(page)).toBeVisible();
  await context.close();
});

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`the message sits in view at ${size.width} × ${size.height}, without scrolling the page`, async ({ browser }) => {
    release = 1;
    broken = 'missing';
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: size });
    const page = await context.newPage();
    await page.goto(`${origin}/#/home`);
    await expect(fallback(page)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Reload app' })).toBeFocused();
    await expect(fallback(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const box = (await fallback(page).boundingBox())!;
    expect(box.y).toBeLessThan(size.height * 0.3);
    await page.screenshot({ path: test.info().outputPath(`boot-fallback-${size.width}.png`) });
    await context.close();
  });
}

test('when every newer release is broken too, the page reloads on its own exactly once', async ({ browser }) => {
  test.setTimeout(180_000);
  release = 0;
  brokenReleases = new Set([1]);
  const context = await swContext(browser);
  const page = await context.newPage();
  await page.goto(`${origin}/#/home`);
  await expect(home(page)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  release = 1;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)), { timeout: 60_000 })
    .toBe(true);
  await takeOver(page);
  // From now on every update check finds a newer release, and every one is broken.
  churn = true;
  let documents = 0;
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++;
  });
  await page.reload();
  // Release 1 fails, a newer one takes over (one automatic reload), fails too: the message, no more reloads.
  await expect(fallback(page)).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(8_000);
  expect(documents).toBe(2);
  await expect(fallback(page)).toBeVisible();
  churn = false;
  await context.close();
});
