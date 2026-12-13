import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { outsideImages } from './fixtures/example-images';
import { ohifFrame, viewportInk } from './fixtures/ohif';

/**
 * "Save everything for a demo" (issue #142). One button, in Settings ›
 * Storage › Offline use and in the examples' "Manage downloads", saves the
 * viewer, the model runtime and every example, with one list of bars; it ends
 * with "Demo ready. Works without a network." and the status bar's "Offline
 * use: ready". Then, with the browser offline, tests 1 to 4 of the wave 4
 * test pass (#140 criteria 1 to 3, #141 criterion 4), and a downloaded
 * example opens too.
 *
 * Downloads of examples are answered by the test: the repository's own files,
 * and the two real public images that are not in it (fixtures/example-images.ts).
 * The viewer and runtime come from the app's own server, through its service worker.
 */

const EXAMPLE_HOST = 'https://raw.githubusercontent.com/**';
const DEMO = 'Save everything for a demo';
const READY = 'Demo ready. Works without a network.';
/** Every file the examples download, each once (two rows share the head CT angiogram, two the liver model). */
const REPO_FILES = ['CT_AVM.nii.gz', 'threshold_seg.onnx', 'threshold_seg.json', 'avm_vessel_bandpass.onnx', 'avm_vessel_bandpass.json', 'liver_vessel_band.onnx', 'liver_vessel_band.json'];

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const settingsDemo = (page: Page) => page.locator('#setting-offline').getByTestId('demo-pack');
const items = (page: Page) => settingsDemo(page).getByTestId('demo-item');
const item = (page: Page, id: string) => settingsDemo(page).locator(`[data-testid="demo-item"][data-item="${id}"]`);

/** Answer the example host with real files; `fail` answers the named files with that status. Returns the files asked for. */
async function serveExamples(context: BrowserContext, images: Map<string, Buffer>, fail: Map<string, number> = new Map()): Promise<string[]> {
  const seen: string[] = [];
  await context.route(EXAMPLE_HOST, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    seen.push(name);
    const status = fail.get(name);
    if (status) return route.fulfill({ status, body: 'error', headers: { 'access-control-allow-origin': '*' } });
    const body = images.get(name) ?? readFileSync(`examples/${name}`);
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
const mb = (bytes: number) => (bytes / 1e6 >= 10 ? `${Math.round(bytes / 1e6)} MB` : `${Number((bytes / 1e6).toFixed(1))} MB`);

/** The demo's size from the build's offline-pack.json and the example files themselves. */
async function realTotal(page: Page, images: Map<string, Buffer>): Promise<number> {
  const pack = (await (await page.request.get('/offline-pack.json')).json()) as Record<string, { size: number }[]>;
  const packBytes = Object.values(pack).flat().reduce((s, f) => s + f.size, 0);
  const files = REPO_FILES.reduce((s, n) => s + readFileSync(`examples/${n}`).length, 0) + [...images.values()].reduce((s, b) => s + b.length, 0);
  return packBytes + files;
}

async function viewerStarted(page: Page): Promise<void> {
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
    const images = await outsideImages();
    test.skip(!images, 'The two example images that are not in this repository could not be fetched.');
    const asked = await serveExamples(context, images!);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto('/#/settings/storage');
    await serviceWorkerInControl(page);
    const demo = settingsDemo(page);
    const start = demo.getByRole('button', { name: DEMO });
    // The size is the real one: the build's pack list and the example files.
    await expect(demo).toContainText(
      `Saves the viewer, the model runtime and all examples on this device (${mb(await realTotal(page, images!))}). Then it works without a network.`,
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

    await expect(demo.getByTestId('demo-status')).toHaveText(READY, { timeout: 420_000 });
    await expect(statusBar(page)).toContainText('Offline use: ready');
    // The row of Offline use agrees.
    await expect(page.locator('#setting-offline').getByTestId('offline-status')).toHaveText(
      'Available offline: viewer yes, model runtime yes, foundation model runtime yes',
    );
    // Each example file was asked for once.
    expect([...asked].sort()).toEqual([...REPO_FILES, ...images!.keys()].sort());
    // "Manage downloads" says the same.
    await page.goto('/#/review/radiology/open');
    await page.getByRole('radio', { name: 'Examples' }).click();
    await page.getByRole('button', { name: 'Manage downloads' }).click();
    await expect(page.getByTestId('examples-panel').getByTestId('demo-status')).toHaveText(READY);
    await expect(page.getByTestId('example-size').filter({ hasText: 'Saved on this device' })).toHaveCount(5);

    // Offline. Tests 1 to 4 again.
    await context.setOffline(true);
    try {
      const clicks = await countClicks(page);
      await page.goto('/#/home');
      await page.reload();
      await expect(checklist(page)).toBeVisible();
      await viewerStarted(page);

      // 1. One click on Home draws the example CT within 10 s.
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

      // 3. Within 30 s of the second click, Export is selected with a result row.
      const t1 = Date.now();
      await run.click();
      await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 30_000 });
      const table = page.getByRole('tabpanel', { name: 'Export' }).getByRole('table');
      await expect(table.locator('tbody tr')).not.toHaveCount(0, { timeout: Math.max(1, 30_000 - (Date.now() - t1)) });
      await expect(table.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) })).toContainText(EXAMPLE_CT.model.voxelsText);
      expect(await clicks()).toBe(2);

      // A downloaded example opens too, and its model runs.
      await page.getByRole('button', { name: 'Open another example' }).click();
      const head = page.locator('[data-testid="example-row"][data-example="avm-threshold"]');
      // Replacing a study that has a result asks first.
      page.once('dialog', (d) => void d.accept());
      await head.getByRole('button', { name: /^Open Head CT angiogram$/ }).click();
      await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 60_000 });
      await page.getByRole('button', { name: 'Run the example model' }).click();
      await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });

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
      await context.setOffline(false);
    }
    expect(errors.filter((e) => !/importScripts.*\/ohif\//.test(e))).toEqual([]);
  });

  test('Cancel stops and keeps what was saved; an item that fails says why and "Try again" saves just it', async ({ page, context }) => {
    const images = await outsideImages();
    test.skip(!images, 'The two example images that are not in this repository could not be fetched.');
    const fail = new Map([['threshold_seg.onnx', 500]]);
    const asked = await serveExamples(context, images!, fail);
    await page.goto('/#/settings/storage');
    await serviceWorkerInControl(page);
    const demo = settingsDemo(page);

    // Cancel while the viewer saves: the run stops, the button comes back with focus.
    await demo.getByRole('button', { name: DEMO }).click();
    const cancel = demo.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await expect(demo).toContainText('Stopped. What was saved is kept.');
    await expect(demo.getByRole('button', { name: DEMO })).toBeFocused();
    await expect(statusBar(page)).not.toContainText(/saving/i);

    // Again: everything is saved but one file, whose server answers 500.
    await demo.getByRole('button', { name: DEMO }).click();
    const head = item(page, 'avm-threshold');
    await expect(head).toHaveAttribute('data-state', 'failed', { timeout: 420_000 });
    await expect(demo.getByRole('button', { name: 'Cancel' })).toHaveCount(0, { timeout: 60_000 });
    await expect(head).toContainText('The download server answered 500.');
    await expect(head).not.toContainText(/\.onnx|\.json|\.nii/);
    await expect(demo.getByRole('alert')).toHaveText('Head CT angiogram could not be saved. Try it again below.');
    // Only that one failed; the rest is saved, and the status bar does not say "ready" for the examples.
    await expect(settingsDemo(page).locator('[data-state="failed"]')).toHaveCount(1);
    await expect(settingsDemo(page).locator('[data-state="saved"]')).toHaveCount(7);
    await expect(demo.getByTestId('demo-status')).toHaveCount(0);

    // The server is back: "Try again" fetches only what that example still lacks (the file that
    // failed, and the one after it, which was never asked for).
    fail.clear();
    asked.length = 0;
    await head.getByRole('button', { name: 'Try again Head CT angiogram' }).click();
    await expect(demo.getByTestId('demo-status')).toHaveText(READY, { timeout: 60_000 });
    expect(asked).toEqual(['threshold_seg.onnx', 'threshold_seg.json']);
    await expect(statusBar(page)).toContainText('Offline use: ready');
  });

  test('"Manage downloads" offers the same button, and shows the run started in Settings', async ({ page, context }) => {
    const images = await outsideImages();
    test.skip(!images, 'The two example images that are not in this repository could not be fetched.');
    await serveExamples(context, images!);
    await page.goto('/#/review/radiology/open');
    await serviceWorkerInControl(page);
    await page.getByRole('radio', { name: 'Examples' }).click();
    await page.getByRole('button', { name: 'Manage downloads' }).click();
    const inPanel = page.getByTestId('examples-panel').getByTestId('demo-pack');
    await expect(inPanel.getByRole('button', { name: DEMO })).toBeVisible();
    await expect(inPanel).toContainText(/Saves the viewer, the model runtime and all examples on this device \(\d+ MB\)\. Then it works without a network\./);
    await inPanel.getByRole('button', { name: DEMO }).click();
    // While it runs, the rows wait (two downloads of one file would race).
    await expect(page.getByRole('button', { name: 'Download and open Head CT angiogram', exact: true })).toBeDisabled();
    await expect(inPanel.getByTestId('demo-item')).toHaveCount(8);
    await expect(inPanel.getByTestId('demo-status')).toHaveText(READY, { timeout: 420_000 });
    // The rows read their files again: each is saved on this device.
    await expect(page.getByTestId('example-size').filter({ hasText: 'Saved on this device' })).toHaveCount(5);
  });
});
