import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { OUTSIDE_FILES, outsideImages } from './fixtures/example-images';
import { ohifFrame, viewportInk } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';
import { routeCacheGaps, watchViewerRequests } from './fixtures/offline-diagnostics';

/**
 * "Save everything for a demo" (issue #142). One button, in Settings ›
 * Storage › Offline use and in the examples' "Manage downloads", saves the
 * viewer, the model runtime and every example, with one list of bars; it ends
 * with "Demo ready. Works without a network." and the status bar's "Offline
 * use: ready". Then, with the browser offline, tests 1 to 4 of the wave 4
 * test pass (#140 criteria 1 to 3, #141 criterion 4), and a downloaded
 * example opens too.
 *
 * Downloads of examples are answered by the test, never by the network. The
 * first test must finish every download, so it also answers with the two real
 * public images that are not in this repository: the test runner fetches them
 * once (fixtures/example-images.ts, checked against their SHA-256, cached in
 * CI). That fetch is the one exception to "no test uses the network"; it
 * fails the test when it cannot be made, unless E2E_NO_EXAMPLE_NETWORK=1 says
 * to skip it on purpose. The other tests answer those two with an error.
 * The viewer and runtime come from the app's own server, through its service worker.
 */

const EXAMPLE_HOST = 'https://raw.githubusercontent.com/**';
const DEMO = 'Save everything for a demo';
const READY = 'Demo ready. Works without a network.';
/** Every file the examples download, each once (two rows share the head CT angiogram, two the liver model). */
const REPO_FILES = ['CT_AVM.nii.gz', 'threshold_seg.onnx', 'threshold_seg.json', 'avm_vessel_bandpass.onnx', 'avm_vessel_bandpass.json', 'liver_vessel_band.onnx', 'liver_vessel_band.json'];

/** The images that are not in this repository; without them the test answers 404. */
const OUTSIDE = new Set(OUTSIDE_FILES.map((f) => f.name));

/** The real images, or a failed test (a skip only when asked for with E2E_NO_EXAMPLE_NETWORK=1). */
async function realImages(): Promise<Map<string, Buffer>> {
  const got = await outsideImages();
  if (got.ok) return got.images;
  if (process.env.E2E_NO_EXAMPLE_NETWORK === '1' && !process.env.CI) {
    test.skip(true, `E2E_NO_EXAMPLE_NETWORK=1: the example images that are not in this repository were not fetched (${got.reason}).`);
  }
  throw new Error(
    `The example images that are not in this repository could not be fetched (${got.reason}). ` +
      'This test needs them once (then they are cached); set E2E_NO_EXAMPLE_NETWORK=1 to skip it on purpose, outside CI.',
  );
}

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const settingsDemo = (page: Page) => page.locator('#setting-offline').getByTestId('demo-pack');
const items = (page: Page) => settingsDemo(page).getByTestId('demo-item');
const item = (page: Page, id: string) => settingsDemo(page).locator(`[data-testid="demo-item"][data-item="${id}"]`);

/** Answer the example host with real files; `fail` answers the named files with that status. Returns the files asked for. */
async function serveExamples(
  context: BrowserContext,
  images: Map<string, Buffer>,
  fail: Map<string, number> = new Map(),
  hold?: Promise<void>,
): Promise<string[]> {
  const seen: string[] = [];
  await context.route(EXAMPLE_HOST, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    seen.push(name);
    if (hold) await hold;
    const status = fail.get(name);
    if (status) return route.fulfill({ status, body: 'error', headers: { 'access-control-allow-origin': '*' } });
    const body = images.get(name) ?? (OUTSIDE.has(name) ? null : readFileSync(`examples/${name}`));
    if (!body) return route.fulfill({ status: 404, body: 'not here', headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({
      status: 200,
      body,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), 'access-control-allow-origin': '*' },
    });
  });
  return seen;
}

async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
}

/** "57 MB", "0.5 MB": as the app says it (lib/offline/assets.ts formatMegabytes). */
const mbText = (bytes: number) => (bytes / 1e6 >= 10 ? `${Math.round(bytes / 1e6)} MB` : `${Number((bytes / 1e6).toFixed(1))} MB`);

/** The demo's size from the build's offline-pack.json and the example files themselves. */
async function realTotal(page: Page, images: Map<string, Buffer>): Promise<number> {
  const pack = (await (await page.request.get('/offline-pack.json')).json()) as Record<string, { size: number }[]>;
  const packBytes = Object.values(pack).flat().reduce((s, f) => s + f.size, 0);
  const files = REPO_FILES.reduce((s, n) => s + readFileSync(`examples/${n}`).length, 0) + [...images.values()].reduce((s, b) => s + b.length, 0);
  return packBytes + files;
}

async function viewerStarted(page: Page): Promise<void> {
  // What the page and the viewer frame were doing, said when the viewer did not start (#252: on CI once, not here).
  const where = () =>
    page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]');
      let viewer: Record<string, unknown> | null = null;
      try {
        const doc = frame?.contentDocument;
        viewer = frame ? { src: frame.getAttribute('src'), path: frame.contentWindow?.location.pathname, readyState: doc?.readyState, title: doc?.title, body: (doc?.body?.innerText ?? '').slice(0, 300) } : null;
      } catch (e) {
        viewer = { error: String(e) };
      }
      return {
        pageReadyState: document.readyState,
        prewarmed: performance.getEntriesByName('tamias:viewer-prewarm').length > 0,
        radiologyMounted: !!document.querySelector('main[data-view="radiology"]'),
        viewer,
        controller: !!navigator.serviceWorker?.controller,
      };
    });
  try {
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
  } catch (e) {
    throw new Error(`${(e as Error).message}\nthe viewer did not start; the page then: ${JSON.stringify(await where().catch((x) => String(x)), null, 1)}`);
  }
}

async function countClicks(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __clicks: number };
    w.__clicks = 0;
    window.addEventListener('click', (e) => void (e.isTrusted && w.__clicks++), true);
  });
  return () => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
}

test.describe('Save everything for a demo', () => {
  test.setTimeout(480_000);

  test('one click saves the viewer, the runtime and every example; then tests 1 to 4 pass offline', async ({ page, context }) => {
    const images = await realImages();
    const asked = await serveExamples(context, images);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Said only when the offline part fails (#255): see fixtures/offline-diagnostics.ts.
    const viewerRequests = await watchViewerRequests(context);
    const gaps: Record<string, string[] | string> = {};
    const noteGaps = async (when: string) => {
      gaps[when] = await routeCacheGaps(page).catch((e) => `could not be read (${(e as Error).message.split('\n')[0]})`);
    };
    const explained = async (run: () => Promise<void>) => {
      try {
        await run();
      } catch (e) {
        const err = e as Error;
        err.message += `\noffline diagnostics: ${JSON.stringify(
          {
            missingFromRouteCache: gaps,
            viewerRequests: viewerRequests.notes(),
            assetFailures: viewerRequests.assetFailures(),
            timeline: viewerRequests.timeline(),
          },
          null,
          1,
        )}`;
        throw err;
      }
    };

    await page.goto('/#/settings/storage');
    await serviceWorkerInControl(page);
    const demo = settingsDemo(page);
    const start = demo.getByRole('button', { name: DEMO });
    // One short line for both buttons; each button's full sentence is its description. The total
    // is the real one: the build's pack list and the example files.
    const total = mbText(await realTotal(page, images));
    await expect(demo.getByTestId('offline-sizes')).toHaveText(/^Viewer and runtime \d+(\.\d)? MB; with all examples \d+(\.\d)? MB\.$/);
    await expect(start).toHaveAccessibleDescription(
      new RegExp(`^Saves the viewer, the model runtime and all examples on this device \\(${total}(, \\d+(\\.\\d)? MB still to download)?\\)\\. Then it works without a network\\.$`),
    );
    await expect(page.locator('#setting-offline').getByRole('button', { name: 'Make available offline' })).toHaveAccessibleDescription(
      /Downloads (\d+ MB once|the remaining \d+ MB) from this app's own site/,
    );
    await start.focus();
    await page.keyboard.press('Enter');

    // One list: the viewer, the model runtime, then each example.
    await expect(items(page)).toHaveCount(2 + 6);
    await expect(items(page).nth(0)).toContainText('Viewer');
    await expect(items(page).nth(1)).toContainText('Model runtime');
    await expect(items(page).nth(2)).toContainText(EXAMPLE_CT.rowName);
    await expect(items(page).nth(2)).toContainText('Comes with the app');
    await expect(items(page).nth(3)).toContainText('Abdominal CT');
    // The item that saves has the bar the example rows use; the button is gone (no second run),
    // Cancel has focus.
    await expect(demo.getByRole('progressbar', { name: 'Viewer' })).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(demo.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(statusBar(page)).toContainText(/saving \d+ ?%/i);

    const ready = demo.getByTestId('demo-status');
    await expect(ready).toHaveText(READY, { timeout: 420_000 });
    // Said once, as the run ends.
    await expect(ready).toHaveAttribute('role', 'status');
    await expect(statusBar(page)).toContainText('Offline use: ready');
    await expect(page.locator('#setting-offline').getByTestId('offline-status')).toHaveText(
      'Available offline: viewer yes, model runtime yes, foundation model runtime yes',
    );
    // Each example file was asked for once.
    expect([...asked].sort()).toEqual([...REPO_FILES, ...images.keys()].sort());

    // "Manage downloads" says the same, without announcing it again on a later visit.
    await page.goto('/#/review/radiology/open');
    await page.getByRole('radio', { name: 'Examples' }).click();
    const manage = page.getByRole('button', { name: 'Manage downloads' });
    if ((await manage.getAttribute('aria-expanded')) !== 'true') await manage.click();
    const inPanel = page.getByTestId('examples-panel').getByTestId('demo-pack');
    await expect(inPanel.getByTestId('demo-status')).toHaveText(READY);
    await page.reload();
    await page.getByRole('radio', { name: 'Examples' }).click();
    await expect(inPanel.getByTestId('demo-status')).toHaveText(READY);
    await expect(inPanel.getByTestId('demo-status')).not.toHaveAttribute('role', 'status');
    await expect(page.getByTestId('example-size').filter({ hasText: 'Saved on this device' })).toHaveCount(5);

    // A file deleted under Manage downloads: the demo is no longer ready and offers the button again.
    await page.getByRole('button', { name: 'Delete mni152.nii.gz' }).click();
    await expect(inPanel.getByRole('button', { name: DEMO })).toBeVisible();
    await expect(inPanel).toContainText(/Saves the viewer, the model runtime and all examples on this device \(\d+ MB, 4\.3 MB still to download\)\./);
    await inPanel.getByRole('button', { name: DEMO }).click();
    await expect(inPanel.getByTestId('demo-status')).toHaveText(READY, { timeout: 60_000 });

    // Offline. Tests 1 to 4 again.
    await context.setOffline(true);
    await noteGaps('going offline');
    viewerRequests.start('offline reload');
    await explained(async () => {
      try {
        const clicks = await countClicks(page);
        await page.goto('/#/home');
        await page.reload();
        await expect(checklist(page)).toBeVisible();
        await viewerStarted(page);

        // 1. One click on Home draws the example CT within 10 s.
        viewerRequests.at('1. example CT');
        const t0 = Date.now();
        await checklist(page).getByTestId('home-example-ct').click();
        await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 10_000 });
        const frame = await ohifFrame(page);
        await expect.poll(() => viewportInk(frame), { timeout: Math.max(1, 10_000 - (Date.now() - t0)) }).toBeGreaterThan(2000);
        expect(await clicks()).toBe(1);

        // 2. Focus is on "Run the example model", the panel's one primary button.
        const run = page.getByRole('button', { name: 'Run the example model' });
        await expect(run).toBeFocused();
        const panel = page.getByRole('complementary', { name: 'Radiology panel' });
        await expect(panel.locator('button.bg-accent-fill:visible')).toHaveCount(1);

        viewerRequests.at('3. run the example model');
        // 3. Within 30 s of the second click, Export is selected with a result row.
        const t1 = Date.now();
        await run.click();
        await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 30_000 });
        const table = page.getByRole('tabpanel', { name: 'Export' }).getByRole('table');
        await expect(table.locator('tbody tr')).not.toHaveCount(0, { timeout: Math.max(1, 30_000 - (Date.now() - t1)) });
        await expect(table.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) })).toContainText(EXAMPLE_CT.model.voxelsText);
        expect(await clicks()).toBe(2);

        // A downloaded example opens too, and its model runs.
        viewerRequests.at('downloaded example');
        await page.getByRole('button', { name: 'Open another example' }).click();
        const head = page.locator('[data-testid="example-row"][data-example="avm-threshold"]');
        // Replacing a study that has a result asks first.
        page.once('dialog', (d) => void d.accept());
        // The app's own question (Close the open study?) is answered yes too (#234).
        await answerQuestions(page);
        await head.getByRole('button', { name: /^Open Head CT angiogram$/ }).click();
        await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 60_000 });
        await page.getByRole('button', { name: 'Run the example model' }).click();
        await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });

        viewerRequests.at('4. cold Home, tissue slide');
        // 4. From a cold Home (what the checklist and recent files keep is cleared, as in examples-flow's
        // "cold profile"; the saved files stay), one click on "Tissue slide": the slide within 10 s,
        // focus on "Run on whole slide".
        await page.goto('/#/home');
        await page.evaluate(() => {
          for (const k of Object.keys(localStorage)) if (/recent|gettingStarted/.test(k)) localStorage.removeItem(k);
        });
        await page.reload();
        await expect(checklist(page)).toContainText('0 of 5');
        const t2 = Date.now();
        await checklist(page).getByTestId('home-example-slide').click();
        await expect(page.getByRole('status', { name: 'Slide metadata' })).toBeVisible({ timeout: 10_000 });
        const slideRun = page.getByRole('complementary', { name: 'Pathology panel' }).getByRole('button', { name: 'Run on whole slide' });
        await expect(slideRun).toBeFocused({ timeout: Math.max(1, 10_000 - (Date.now() - t2)) });
        // And its model runs offline.
        await page.keyboard.press('Enter');
        await expect(page.getByRole('complementary', { name: 'Pathology panel' }).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({
          timeout: 60_000,
        });

        await expect(page.getByText('Connect once to download the viewer and model runtime')).toHaveCount(0);
      } finally {
        await noteGaps('end of the offline part');
        viewerRequests.stop();
        await context.setOffline(false);
      }
      expect(errors.filter((e) => !/importScripts.*\/ohif\//.test(e))).toEqual([]);
    });
  });

  test('Cancel keeps what was saved; failed items say why, and "Try again" saves just that one (no network)', async ({ page, context }) => {
    // The two images that are not in this repository answer 404; one repository file answers 500.
    const fail = new Map([['threshold_seg.onnx', 500]]);
    const asked = await serveExamples(context, new Map(), fail);
    await page.goto('/#/settings/storage');
    await serviceWorkerInControl(page);
    const demo = settingsDemo(page);

    // Cancel while the viewer saves: the run stops in the words "Make available offline" uses,
    // and the button comes back with focus.
    await demo.getByRole('button', { name: DEMO }).click();
    const cancel = demo.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    await cancel.press('Enter');
    await expect(demo).toContainText('Stopped. What was downloaded is kept.');
    await expect(demo.getByRole('button', { name: DEMO })).toBeFocused();
    await expect(statusBar(page)).not.toContainText(/saving/i);

    // Again, from the keyboard: three examples fail, the rest is saved.
    await demo.getByRole('button', { name: DEMO }).press('Enter');
    // A full run starts every row afresh: none keeps "Not saved" from the cancelled run.
    await expect(demo.locator('[data-state="stopped"]')).toHaveCount(0);
    await expect(demo.getByRole('button', { name: 'Cancel' })).toHaveCount(0, { timeout: 420_000 });
    const failed = demo.locator('[data-testid="demo-item"][data-state="failed"]');
    await expect(failed).toHaveCount(3);
    await expect(item(page, 'liver-vessels-ct-abdo')).toContainText('The download server answered 404.');
    await expect(item(page, 'brain-mr-mni')).toContainText('The download server answered 404.');
    const head = item(page, 'avm-threshold');
    await expect(head).toContainText('The download server answered 500.');
    await expect(demo.getByTestId('demo-list')).not.toContainText(/\.onnx|\.json|\.nii/);
    await expect(demo.getByRole('alert')).toHaveText('3 items could not be saved. Try each one again below.');
    await expect(demo.locator('[data-state="saved"]')).toHaveCount(5);
    await expect(demo.getByTestId('demo-status')).toHaveCount(0);
    // Focus is on the first "Try again".
    await expect(item(page, 'liver-vessels-ct-abdo').getByRole('button', { name: 'Try again Abdominal CT' })).toBeFocused();
    // The status bar's item is about the viewer and runtimes, which are saved: it says "ready" while
    // an example failed. The demo itself does not say "Demo ready".
    await expect(statusBar(page)).toContainText('Offline use: ready');

    // The server is back for the repository's files: "Try again" on the head CT angiogram fetches only
    // what that example still lacks (the file that failed, and the one after it, never asked for).
    fail.clear();
    asked.length = 0;
    await head.getByRole('button', { name: 'Try again Head CT angiogram' }).click();
    await expect(head).toHaveAttribute('data-state', 'saved', { timeout: 60_000 });
    expect(asked).toEqual(['threshold_seg.onnx', 'threshold_seg.json']);
    // The other two still say why, with their own "Try again".
    await expect(failed).toHaveCount(2);
    await expect(demo.getByRole('alert')).toHaveText('2 items could not be saved. Try each one again below.');
  });

  test('"Manage downloads" and Settings show one shared run; the rows wait while it runs (no network)', async ({ page, context }) => {
    // Every example answer is held back, so the run stays on the first example.
    let release = () => {};
    const hold = new Promise<void>((r) => (release = r));
    await serveExamples(context, new Map(), new Map(), hold);
    await page.goto('/#/review/radiology/open');
    await serviceWorkerInControl(page);
    await page.getByRole('radio', { name: 'Examples' }).click();
    const manage = page.getByRole('button', { name: 'Manage downloads' });
    if ((await manage.getAttribute('aria-expanded')) !== 'true') await manage.click();
    const inPanel = page.getByTestId('examples-panel').getByTestId('demo-pack');
    // The issue's helper in full here.
    await expect(inPanel.locator('#demo-pack-help')).toHaveText(
      /^Saves the viewer, the model runtime and all examples on this device \(\d+ MB(, \d+ MB still to download)?\)\. Then it works without a network\.$/,
    );
    await inPanel.getByRole('button', { name: DEMO }).click();
    await expect(inPanel.locator('[data-item="liver-vessels-ct-abdo"]')).toHaveAttribute('data-state', 'saving', { timeout: 120_000 });
    // While it runs the rows wait (two downloads of one file would race), and a second start is not offered.
    await expect(page.getByRole('button', { name: 'Download and open Head CT angiogram', exact: true })).toBeDisabled();
    await expect(inPanel.getByRole('button', { name: DEMO })).toHaveCount(0);
    await expect(inPanel.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(inPanel.getByTestId('demo-item')).toHaveCount(8);

    // Settings shows the same run: its list and its Cancel, not a second start button.
    await page.goto('/#/settings/storage');
    const demo = settingsDemo(page);
    await expect(demo.locator('[data-item="liver-vessels-ct-abdo"]')).toHaveAttribute('data-state', 'saving');
    await expect(demo.getByRole('button', { name: DEMO })).toHaveCount(0);
    await demo.getByRole('button', { name: 'Cancel' }).click();
    await expect(demo).toContainText('Stopped. What was downloaded is kept.');
    release();
  });
});
