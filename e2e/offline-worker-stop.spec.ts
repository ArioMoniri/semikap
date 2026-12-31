import { expect, test, type CDPSession, type Page, type Request } from '@playwright/test';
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
 * From the first request for a numbered part of the viewer (a chunk) made after this is called,
 * stop the service worker every `everyMs`, until one of the viewer's requests has failed or `forMs`
 * has passed. Returns the viewer requests that failed; `dispose` stops listening.
 */
function stopWorkerWhileViewerLoads(page: Page, cdp: CDPSession, o: { everyMs: number; forMs: number }) {
  const failed: string[] = [];
  let started = false;
  let done: () => void = () => {};
  const finished = new Promise<void>((r) => (done = r));
  const onFailed = (r: Request) => {
    const path = new URL(r.url()).pathname;
    if (VIEWER_PART.test(path)) failed.push(`${path} ${r.failure()?.errorText ?? '?'}`);
  };
  const onRequest = (r: Request) => {
    if (started || r.serviceWorker() || !/^\/ohif\/\d+\.[\w.]*(js|css)$/.test(new URL(r.url()).pathname)) return;
    started = true;
    const t0 = Date.now();
    void (async () => {
      while (failed.length === 0 && Date.now() - t0 < o.forMs) {
        await within(cdp.send('ServiceWorker.stopAllWorkers').catch(() => undefined), 5_000);
        await new Promise((res) => setTimeout(res, o.everyMs));
      }
      // A few more once one has failed: the viewer meets more than one cut-off load.
      for (let i = 0; i < 3; i++) {
        await new Promise((res) => setTimeout(res, o.everyMs));
        await within(cdp.send('ServiceWorker.stopAllWorkers').catch(() => undefined), 5_000);
      }
      done();
    })();
  };
  page.on('requestfailed', onFailed);
  page.on('request', onRequest);
  const dispose = () => {
    page.off('requestfailed', onFailed);
    page.off('request', onRequest);
  };
  return { failed, finished, dispose };
}

/**
 * Reload until a viewer document has had some of its loads cut off by the stops, at most
 * `attempts` times: whether a stop lands while the worker answers a request is a matter of timing
 * (#360: on CI once, none did). The document left on screen is the one whose loads were cut off.
 */
async function viewerWithCutOffLoads(page: Page, cdp: CDPSession, attempts: number) {
  const tried: string[] = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const stopper = stopWorkerWhileViewerLoads(page, cdp, { everyMs: 50, forMs: 3_000 });
    await page.reload();
    await expect(checklist(page)).toBeVisible();
    const asked = await within(stopper.finished.then(() => true), 60_000);
    stopper.dispose();
    tried.push(`attempt ${attempt}: ${asked ? `${stopper.failed.length} failed` : 'the viewer asked for none of its parts'}`);
    if (stopper.failed.length > 0) return { failed: stopper.failed, tried };
  }
  return { failed: [] as string[], tried };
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
    let cut: { failed: string[]; tried: string[] } = { failed: [], tried: [] };
    try {
      await page.goto('/#/home');
      // As the browser may on its own, but often: every 50 ms while the viewer asks for its parts.
      cut = await viewerWithCutOffLoads(page, cdp, 6);
      console.log(`viewer documents tried: ${cut.tried.join('; ')}`);
      // The stops did end some of the viewer's loads (ERR_ABORTED, or ERR_FAILED while the worker
      // started again): otherwise this test would show nothing.
      expect(cut.failed.length, `failed viewer requests: ${JSON.stringify(cut)}`).toBeGreaterThan(0);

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
        .poll(() => viewportInk(frame), { timeout: 60_000, message: `the CT did not draw; page errors ${JSON.stringify(errors)}; failed requests ${JSON.stringify(cut.failed)}` })
        .toBeGreaterThan(2000);
      await expect(page.getByText('Connect once to download the viewer and model runtime')).toHaveCount(0);
      await expect(page.getByText('The viewer did not start')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    expect(errors.filter((e) => CHUNK_FAILED.test(e)), `viewer requests that failed: ${JSON.stringify(cut.failed)}`).toEqual([]);
  });
});
