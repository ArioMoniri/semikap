import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { openCtAvm, waitForViewer } from './fixtures/ohif';
import { expectNothingFloatsOverWork } from './fixtures/notices';

/**
 * B-05 (issue #138): a new app version must never reload the page while a
 * study is open. Before the fix the build's service worker took over as soon
 * as it was installed and the page reloaded by itself 1 to 2 s later, losing
 * the open study.
 *
 * "A new version is published" is done the way a deploy does it: the same
 * site starts answering /sw.js with different bytes. The spec serves the
 * build through a small proxy on its own port (its own origin, so its own
 * service worker) and appends a comment to sw.js on demand.
 */

let server: Server;
let origin = '';
let build = 0;

test.beforeAll(async ({ baseURL }) => {
  server = createServer((req, res) => {
    void (async () => {
      try {
        const upstream = await fetch(`${baseURL}${req.url ?? '/'}`, {
          headers: req.headers.range ? { range: req.headers.range } : {},
        });
        const headers: Record<string, string> = {};
        upstream.headers.forEach((v, k) => {
          // fetch() has already decoded the body.
          if (k !== 'content-encoding' && k !== 'content-length' && k !== 'transfer-encoding') headers[k] = v;
        });
        let body = Buffer.from(await upstream.arrayBuffer());
        if ((req.url ?? '').split('?')[0] === '/sw.js' && build > 0) {
          body = Buffer.concat([body, Buffer.from(`\n// build ${build}\n`)]);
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

/** Is a new version installed and waiting? Null while the page is reloading. */
const waiting = (page: Page) =>
  page
    .evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting))
    .catch(() => null);

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });

test('a new version waits for "Reload now": the open study is not lost', async ({ browser }) => {
  build = 0;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${origin}/#/radiology`);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  await waitForViewer(page);
  await openCtAvm(page);
  const study = page.getByRole('status', { name: 'Study' });
  // A mark on this document: a reload would lose it.
  await page.evaluate(() => {
    (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
  });
  const sameDocument = () =>
    page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true).catch(() => null);
  await expect(statusBar(page).getByRole('button', { name: 'Update ready' })).toHaveCount(0);

  // Publish a new build and let the browser find it.
  build = 1;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));

  // The new worker installs and waits. Before the fix the page reloaded here.
  await expect.poll(() => waiting(page), { timeout: 60_000 }).toBe(true);
  const item = statusBar(page).getByRole('button', { name: 'Update ready' });
  await expect(item).toBeVisible();
  // Give the old behaviour time to happen (it took 1 to 2 s): nothing reloads.
  await page.waitForTimeout(5_000);
  expect(await sameDocument()).toBe(true);
  await expect(study).toContainText('CT_AVM.nii.gz');
  // Nothing was laid over the study to say so.
  await expectNothingFloatsOverWork(page);

  // The item opens a small dialog; "Not now" closes it and changes nothing.
  await item.click();
  const dialog = page.getByRole('dialog', { name: 'Update ready' });
  await expect(dialog).toContainText('A new version is ready.');
  // What "Reload now" does, said plainly (M3, N1): a study is open with nothing drawn on it, so nothing is lost.
  await expect(dialog).toContainText('A new version is ready. Reload when you are done with this study.');
  await expect(dialog).toContainText('Reloading closes the open study; open it again afterwards.');
  await expect(dialog).not.toContainText('lost');
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(item).toBeFocused();
  expect(await sameDocument()).toBe(true);
  await expect(study).toContainText('CT_AVM.nii.gz');
  await expect(item).toBeVisible();

  // "Reload now" is the only thing that reloads.
  await item.click();
  await dialog.getByRole('button', { name: 'Reload now' }).click();
  await expect.poll(sameDocument, { timeout: 60_000 }).toBe(false);
  await waitForViewer(page);
  // The new version is in control and nothing is waiting any more.
  await expect.poll(() => waiting(page)).toBe(false);
  await expect(statusBar(page).getByRole('button', { name: 'Update ready' })).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});

test('another tab applying the update does not reload this one', async ({ browser }) => {
  build = 10;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'allow' });
  const first = await context.newPage();
  await first.goto(`${origin}/#/radiology`);
  await expect
    .poll(() => first.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  await waitForViewer(first);
  await openCtAvm(first);
  await first.evaluate(() => {
    (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
  });

  const second = await context.newPage();
  await second.goto(`${origin}/#/home`);
  await expect(second.getByRole('main', { name: 'Home' })).toBeVisible();

  build = 11;
  await second.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  await expect.poll(() => waiting(second), { timeout: 60_000 }).toBe(true);
  const item = statusBar(second).getByRole('button', { name: 'Update ready' });
  await item.click();
  await second.getByRole('dialog', { name: 'Update ready' }).getByRole('button', { name: 'Reload now' }).click();
  await expect.poll(() => waiting(second), { timeout: 60_000 }).toBe(false);
  await expect(second.getByRole('main', { name: 'Home' })).toBeVisible();

  // The first tab keeps its document and its study. It is not "ready to update": it is out of date (M2).
  await first.waitForTimeout(3_000);
  expect(await first.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true)).toBe(true);
  await expect(first.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  const stale = statusBar(first).getByRole('button', { name: 'Out of date' });
  await expect(stale).toBeVisible();
  await expect(statusBar(first).getByRole('button', { name: 'Update ready' })).toHaveCount(0);
  await stale.click();
  const dialog = first.getByRole('dialog', { name: 'Out of date' });
  await expect(dialog).toContainText('This tab is out of date. Reload it to keep working.');
  await expect(dialog).toContainText('Reloading closes the open study; open it again afterwards.');
  await expect(dialog).not.toContainText('lost');
  // "Reload now" reloads it onto the new version.
  await first.evaluate(() => {
    (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
  });
  await dialog.getByRole('button', { name: 'Reload now' }).click();
  await expect
    .poll(() => first.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true).catch(() => null), { timeout: 60_000 })
    .toBe(false);
  await expect(statusBar(first).getByRole('button', { name: 'Out of date' })).toHaveCount(0);
  await context.close();
});
