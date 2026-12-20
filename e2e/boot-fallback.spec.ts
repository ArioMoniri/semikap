import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';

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
let entry = ''; // /assets/index-<hash>.js of the build

const brokenEntry = () => entry.replace(/\.js$/, '-r1.js');

test.beforeAll(async ({ baseURL }) => {
  const html = await (await fetch(`${baseURL}/index.html`)).text();
  entry = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1] ?? '';
  expect(entry).toMatch(/^\/assets\/index-[\w-]+\.js$/);
  server = createServer((req, res) => {
    void (async () => {
      try {
        const url = req.url ?? '/';
        const path = url.split('?')[0];
        if (release === 1 && path === brokenEntry()) {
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
        if (release === 1 && isHtml) {
          body = Buffer.from(body.toString('utf8').replace(entry, brokenEntry()));
        }
        if (release > 0 && path === '/sw.js') {
          let text = body.toString('utf8');
          if (release === 1) text = text.replace(`"${entry.slice(1)}"`, `"${brokenEntry().slice(1)}"`);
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

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'allow' });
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
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
        void navigator.serviceWorker.getRegistration().then((r) => r?.waiting?.postMessage({ type: 'SKIP_WAITING' }));
      })
  );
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'allow' });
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
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
        void navigator.serviceWorker.getRegistration().then((r) => r?.waiting?.postMessage({ type: 'SKIP_WAITING' }));
      })
  );
  // The fixed release is out before the page loads the broken one: the page reloads onto it by itself.
  release = 2;
  await page.reload();
  await expect(home(page)).toBeVisible({ timeout: 60_000 });
  await expect(fallback(page)).toBeHidden();
  await context.close();
});
