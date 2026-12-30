import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { ohifFrame, viewportInk } from './fixtures/ohif';

/**
 * Issue #255: after the viewer was saved for offline use, a viewer document
 * raised "Loading chunk N failed" (net::ERR_ABORTED, frame /ohif/) while it
 * kept running, on CI only. The cause: the browser stopped the service
 * worker while it was answering the viewer's requests for its parts. A
 * browser may stop a service worker at any time (an idle or busy worker, low
 * memory); every request it was answering then ends as ERR_ABORTED, and the
 * viewer's chunk loader gave up on the first failure, so the viewer document
 * was left broken. Nothing was missing from the cache.
 *
 * Here the test stops the worker itself (CDP ServiceWorker.stopAllWorkers),
 * as the browser does on its own, while the viewer loads its parts offline.
 * Every part must still load (the viewer asks again once the worker has
 * started again), the viewer must start, and the example CT must draw.
 *
 * Real image: the example CT that ships with the app (examples/real/chest_ct.nii.gz).
 */

const CHUNK_FAILED = /Loading (CSS )?chunk \S+ failed/;
const VIEWER_PART = /\/ohif\/[\w.-]+\.(js|css)$/;

const statusLine = (page: Page) => page.locator('#setting-offline').getByTestId('offline-status');
const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });

async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
}

/** Make available offline (the viewer and the runtimes), from Settings › Storage. */
async function saveForOffline(page: Page): Promise<void> {
  await page.goto('/#/settings/storage');
  await serviceWorkerInControl(page);
  await page.locator('#setting-offline').getByRole('button', { name: 'Make available offline' }).click();
  await expect(statusLine(page)).toHaveText('Available offline: viewer yes, model runtime yes, foundation model runtime yes', {
    timeout: 300_000,
  });
}

/** A CDP call that gives up after `ms` (a stop can be slow to answer while the worker starts again). */
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);

/**
 * Stop the service worker at each of `atMs` after the first request for a numbered part of the
 * viewer (a chunk) made after this is called. Returns the viewer requests that failed.
 */
function stopWorkerWhileViewerLoads(page: Page, cdp: CDPSession, atMs: readonly number[]) {
  const failed: string[] = [];
  let started = false;
  let done: () => void = () => {};
  const finished = new Promise<void>((r) => (done = r));
  page.on('requestfailed', (r) => {
    const path = new URL(r.url()).pathname;
    if (VIEWER_PART.test(path)) failed.push(`${path} ${r.failure()?.errorText ?? '?'}`);
  });
  page.on('request', (r) => {
    if (started || r.serviceWorker() || !/^\/ohif\/\d+\.[\w.]*(js|css)$/.test(new URL(r.url()).pathname)) return;
    started = true;
    const t0 = Date.now();
    void (async () => {
      for (const at of atMs) {
        await new Promise((res) => setTimeout(res, Math.max(0, t0 + at - Date.now())));
        await within(cdp.send('ServiceWorker.stopAllWorkers').catch(() => undefined), 5_000);
      }
      done();
    })();
  });
  return { failed, finished };
}

test.describe('offline: the browser stops the service worker while the viewer loads (#255)', () => {
  test.setTimeout(420_000);

  test('every viewer part still loads, the viewer starts and the example CT draws', async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await saveForOffline(page);

    await context.setOffline(true);
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    // As the browser may on its own, but often: every 100 ms for the first 1.2 s of the viewer's parts.
    const stopper = stopWorkerWhileViewerLoads(page, cdp, Array.from({ length: 13 }, (_, i) => i * 100));
    try {
      await page.goto('/#/home');
      await page.reload();
      await expect(checklist(page)).toBeVisible();
      await expect(within(stopper.finished.then(() => true), 60_000), 'the viewer asked for none of its parts').resolves.toBe(true);
      // The stops did end some of the viewer's loads (ERR_ABORTED, or ERR_FAILED while the worker
      // started again): otherwise this test would show nothing.
      expect(stopper.failed.length, `failed viewer requests: ${JSON.stringify(stopper.failed)}`).toBeGreaterThan(0);

      // The viewer starts.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const frame = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]');
              return !!(frame?.contentWindow as unknown as { services?: unknown } | null)?.services;
            }),
          { timeout: 90_000 },
        )
        .toBe(true);

      // The example CT opens from Home and draws.
      await checklist(page).getByTestId('home-example-ct').click();
      await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 60_000 });
      const frame = await ohifFrame(page);
      await expect
        .poll(() => viewportInk(frame), { timeout: 60_000, message: `the CT did not draw; page errors ${JSON.stringify(errors)}; failed requests ${JSON.stringify(stopper.failed)}` })
        .toBeGreaterThan(2000);
      await expect(page.getByText('Connect once to download the viewer and model runtime')).toHaveCount(0);
      await expect(page.getByText('The viewer did not start')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    expect(errors.filter((e) => CHUNK_FAILED.test(e)), `viewer requests that failed: ${JSON.stringify(stopper.failed)}`).toEqual([]);
  });
});

test.describe('a workspace whose code failed to load once (#255)', () => {
  // The page's own requests, so the test can end one: as a stopped service worker ends them.
  test.use({ serviceWorkers: 'block' });

  test('the tissue slide still opens from Home: the code of its workspace is asked for again', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // What the page did, said only if the slide does not show (#359: it did not, once, on CI).
    const t0 = Date.now();
    const seen: string[] = [];
    const at = () => `+${Date.now() - t0} ms`;
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && seen.push(`${at()} console ${m.type()}: ${m.text().slice(0, 300)}`));
    page.on('requestfailed', (r) => /\/assets\//.test(r.url()) && seen.push(`${at()} failed ${new URL(r.url()).pathname} ${r.failure()?.errorText}`));
    const asked: string[] = [];
    await page.route(/\/assets\/PathologyShell-[\w-]+\.js$/, (route) => {
      asked.push(route.request().url());
      seen.push(`${at()} asked (${asked.length}) ${route.request().resourceType()}`);
      return asked.length === 1 ? route.abort('aborted') : route.continue();
    });
    await page.goto('/#/home');
    seen.push(`${at()} click`);
    await checklist(page).getByTestId('home-example-slide').click();
    try {
      await expect(page.getByRole('status', { name: 'Slide metadata' })).toBeVisible({ timeout: 30_000 });
    } catch (e) {
      const page_ = await page
        .evaluate(() => ({
          crashes: (JSON.parse(localStorage.getItem('tamias-crash-log') ?? '{"entries":[]}') as { entries: { source: string; message: string }[] }).entries.map(
            (c) => `${c.source}: ${c.message}`,
          ),
          loads: performance
            .getEntriesByType('resource')
            .filter((r) => r.name.includes('PathologyShell'))
            .map((r) => `${Math.round(r.startTime)} ms, ${Math.round(r.duration)} ms, ${(r as PerformanceResourceTiming).transferSize} B, status ${(r as PerformanceResourceTiming).responseStatus}`),
        }))
        .catch((x) => String(x));
      (e as Error).message += `\nwhat happened: ${JSON.stringify({ seen, errors, page: page_ }, null, 1)}`;
      throw e;
    }
    await expect(page.getByText('Pathology could not be opened')).toHaveCount(0);
    expect(asked).toHaveLength(2);
    expect(errors).toEqual([]);
  });
});
