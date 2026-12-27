import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { addModelInReview, dropFiles, example, ohifFrame, shippedExampleRow as shippedRow, viewportInk, waitForViewer } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { answerQuestions } from './fixtures/ask';

/**
 * The examples that ship with the app (UX spec §4). Steps 1 and 2 of the
 * checklist (open the example CT, a real one, and run the example model) and the Foundation
 * toy demo use no host but the app's own: every request to another origin is
 * refused and recorded. Then, truly offline with the service worker installed:
 * before the viewer and model runtime were ever downloaded the app says so
 * plainly, and after Settings › "Make available offline" the example opens and
 * runs with no network at all.
 */

const CONNECT_ONCE = 'Connect once to download the viewer and model runtime, then this works offline.';
/** Said once, in the viewer, when it is not saved for offline use (#140). */
const VIEWER_NOT_SAVED = 'The viewer is not saved for offline use yet. Connect once, then it works offline.';

const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
/** How often a sentence shows on the page. */
const timesShown = (page: Page, text: string) => page.getByText(text, { exact: false }).filter({ visible: true }).count();

/** Refuse and record every request that leaves the app's origin (pages and workers). */
async function blockOtherOrigins(context: BrowserContext, origin: string): Promise<string[]> {
  const external: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (/^(https?|wss?):/.test(url) && new URL(url).origin !== origin) {
      external.push(url);
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  return external;
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** The service worker has installed (precache done) and controls the page. */
async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
      timeout: 60_000,
    })
    .toBe(true);
}

test.describe('with no third-party hosts', () => {
  // Requests a service worker makes are not routed; without it every request is seen.
  test.use({ serviceWorkers: 'block' });
  test.setTimeout(240_000);

  test('Get started: open the example study and run the example model', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(checklist(page)).toContainText('0 of 5');

    // Step 1's "CT scan" opens the example at once: one click from Home to a drawn study (#140).
    await checklist(page).getByTestId('home-example-ct').click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await expect(study(page)).toContainText(EXAMPLE_CT.dimsText);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // The row says what the image is, where it is from and under which licence: a real CT.
    const bundled = shippedRow(page);
    await expect(bundled).toHaveCount(1);
    await expect(bundled).toContainText(EXAMPLE_CT.rowName);
    // The row's title says "Chest CT"; the line under it is the credit its licence asks for.
    await expect(bundled).toContainText('Lung-PET-CT-Dx (Li et al. 2020, TCIA) via NCI Imaging Data Commons, CC BY 4.0, modified.');
    await expect(page.getByTestId('examples-panel')).not.toContainText(/synthetic|made up|phantom/i);

    // Next step: focus waits on "Run the example model", even after the viewer has
    // finished taking focus for the new study.
    const run = page.getByRole('button', { name: 'Run the example model' });
    await expect(run).toBeFocused();
    await page.waitForTimeout(2_500);
    await expect(run).toBeFocused();
    await expect(bundled.getByText('Marks every voxel over 150 HU: bone, and vessels with contrast. Not a clinical model.')).toBeVisible();
    // Where it works offline is said under "Manage downloads".
    await page.getByRole('button', { name: 'Manage downloads' }).click();
    await expect(page.getByTestId('examples-panel')).toContainText(
      'The example that comes with the app works offline after the viewer and model runtime have loaded once.',
    );
    await run.focus();
    await page.keyboard.press('Enter');
    await expect(frame.getByText(EXAMPLE_CT.model.label).first()).toBeVisible({ timeout: 120_000 });
    // A finished run opens Export, which says the result is an example's.
    await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible();
    await expect(page.getByText('Example result. Not a clinical model.')).toBeVisible();
    // The numbers are the file's own (tests/shipped-example.test.ts recomputes them).
    const result = page.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) });
    await expect(result).toContainText(EXAMPLE_CT.model.voxelsText);
    await expect(result).toContainText(EXAMPLE_CT.model.volumeCell);
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByText(/^Finished on (wasm|webgpu|webnn)/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Run model on this series/ })).toBeEnabled();

    // Home: steps 1 and 2 are done.
    await page.goto('/#/home');
    await expect(checklist(page)).toContainText('2 of 5');
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Run panel: "Try with example data" opens the study and loads the model once', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    await page.goto('/#/radiology/model');
    await waitForViewer(page);
    const runSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Run', exact: true }) });
    await runSection.getByRole('button', { name: 'Try with example data' }).click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled();
    await expect(run).toBeFocused();
    await page.waitForTimeout(2_500);
    await expect(run).toBeFocused();
    expect(external).toEqual([]);
  });

  test('online with no service worker, a broken model shows its real error, not "connect once"', async ({ page }) => {
    await page.goto('/#/radiology/model');
    await waitForViewer(page);
    await page.getByRole('tab', { name: 'Open' }).click();
    await page.getByRole('radio', { name: 'Examples' }).click();
    await shippedRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await page.getByRole('tab', { name: 'Run' }).click();
    const manifest = JSON.parse(readFileSync('examples/offline/threshold_demo.json', 'utf8')) as Record<string, unknown>;
    delete manifest.sha256;
    manifest.name = 'Broken model';
    await addModelInReview(page, [
      { name: 'broken.onnx', base64: Buffer.from('this is not an ONNX model').toString('base64') },
      { name: 'broken.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    // The model was added although its check found problems: a plain sentence, with the runtime's real error under Details.
    const alert = page.getByRole('alert', { name: 'Errors' });
    await expect(alert).toContainText('This model could not be started. Library › Details lists the problems found.', { timeout: 60_000 });
    // The runtime's own error is in the Problems list, behind "Technical details".
    await alert.getByRole('button', { name: 'Details' }).click();
    await expect(page.getByRole('dialog', { name: 'Problems' })).toContainText(/Inference failed: /);
    await expect(page.getByText(CONNECT_ONCE)).toHaveCount(0);
  });

  test('Foundation: the example models from Library embed the toy images in Review, and the benchmark compares the toy encoders', async ({
    page,
    context,
    baseURL,
  }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    await page.goto('/#/library/models?kind=foundation');
    const library = page.getByRole('main', { name: 'Library' });
    await library.getByRole('button', { name: 'Add the example models' }).click();
    await library.getByRole('button', { name: 'Toy encoder A (toy demo)' }).click();
    await page.getByRole('complementary', { name: 'Details' }).getByRole('button', { name: 'Try on the example images' }).click();
    await expect(page).toHaveURL(/#\/review\/radiology\/run$/);
    const emb = page.getByTestId('foundation-embedding-results');
    await expect(emb).toContainText('Toy encoder A (toy demo) 1.0.0 (fp32): 24 images, 16 dimensions', { timeout: 60_000 });
    await expect(emb.locator('tbody tr')).toHaveCount(24);
    await expect(page.getByText('Toy demo: tiny made-up encoders on 24 real image patches (chest CT and colon H&E).')).toBeVisible();

    // The benchmark's own example (Evaluate, foundation encoders) loads both toy encoders and compares them at once.
    // It is offered while no encoder is loaded, so reload first (a reload unloads models; Library keeps them).
    await page.goto('/#/evaluate/new/cases?kind=foundation');
    await page.reload();
    const bench = page.getByTestId('foundation-benchmark-panel');
    await bench.getByRole('button', { name: 'Try with example data' }).click();
    const results = page.getByTestId('foundation-bench-encoder-results');
    await expect(results).toContainText('Toy demo (real image patches, not real models): 24 images, 3 classes (bone, colon, lung)', {
      timeout: 60_000,
    });
    await expect(results).toContainText('Toy encoder B (toy demo)');
    // The labels are the toy demo's own, not a file the user chose.
    await expect(bench).toContainText('Using the toy demo labels (lung, bone, colon tissue).');
    // Leave-one-out kNN accuracy of encoder A (24 of 24) and B (22 of 24), as in e2e/foundation.spec.ts.
    await expect(results.getByTestId('foundation-bench-knn').first()).toHaveText('1.000');
    await expect(results.getByTestId('foundation-bench-knn')).toHaveText(['1.000', '0.917']);
    await expect(page.getByTestId('foundation-bench-pairs').locator('tbody tr')).toHaveCount(1);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test.describe('offline, with the service worker installed', () => {
  test.setTimeout(300_000);

  test('after a Home-only visit, the viewer says to connect once instead of hanging', async ({ page, context }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(checklist(page)).toBeVisible();
    await serviceWorkerInControl(page);
    await context.setOffline(true);
    try {
      await page.reload();
      const t0 = Date.now();
      await checklist(page).getByTestId('home-example-ct').click();
      const viewer = page.getByRole('region', { name: 'Image viewer' });
      await expect(viewer).toContainText('Viewer not available offline', { timeout: 15_000 });
      await expect(viewer).toContainText(VIEWER_NOT_SAVED);
      await expect(study(page)).toContainText('Viewer not available offline');
      // The example cannot open: its button is disabled and points to that one sentence.
      const open = shippedRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true });
      await expect(open).toBeDisabled({ timeout: 10_000 });
      expect(Date.now() - t0).toBeLessThan(25_000);
      await expect(open).not.toHaveAttribute('aria-busy', 'true');
      await expect(open).toHaveAccessibleDescription(new RegExp(VIEWER_NOT_SAVED.replace(/\./g, '\\.')));
      // Said once, in one place (#140): no second copy in the side panel, no raw error.
      expect(await timesShown(page, 'The viewer is not saved for offline use yet')).toBe(1);
      await expect(page.getByText(/Could not open the example/)).toHaveCount(0);
      await expect(page.getByTestId('examples-panel').getByRole('alert')).toHaveCount(0);
      await expect(page.getByText(/named property|Failed to create inference session/)).toHaveCount(0);
      expect(errors.filter((e) => /named property/.test(e))).toEqual([]);
    } finally {
      await context.setOffline(false);
    }
  });

  test('connection drops mid-session: the example says to connect once within seconds, then opens once back online', async ({
    page,
    context,
  }) => {
    // Online, Home only: the viewer's main bundle starts in the background, its other parts are not cached.
    await page.goto('/');
    await expect(checklist(page)).toBeVisible();
    await serviceWorkerInControl(page);
    // As in the report: the viewer has started (it reports ready) before the connection drops.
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
    await context.setOffline(true);
    const open = shippedRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true });
    try {
      // No reload: the page keeps running as it was. "CT scan" tries to open the example at once.
      const t0 = Date.now();
      await checklist(page).getByTestId('home-example-ct').click();
      const viewer = page.getByRole('region', { name: 'Image viewer' });
      await expect(viewer).toContainText('Viewer not available offline', { timeout: 5_000 });
      expect(Date.now() - t0).toBeLessThan(5_000);
      await expect(viewer).toContainText(VIEWER_NOT_SAVED);
      // The row is not left busy; its button waits for the viewer.
      await expect(open).toBeDisabled();
      await expect(open).not.toHaveAttribute('aria-busy', 'true');
      expect(await timesShown(page, 'The viewer is not saved for offline use yet')).toBe(1);
      await expect(page.getByText(/Could not open the example/)).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    // Back online, no reload: the viewer starts afresh and the example opens.
    await expect(page.getByText(VIEWER_NOT_SAVED)).toHaveCount(0);
    await waitForViewer(page);
    await expect(open).toBeEnabled();
    await open.click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await expect(page.getByText(CONNECT_ONCE)).toHaveCount(0);
    await expect(page.getByText(VIEWER_NOT_SAVED)).toHaveCount(0);
  });

  test('after using the viewer online, the connection drops: the model runs and a study opens offline, no reload', async ({
    page,
    context,
  }) => {
    const errors = watchErrors(page);
    await page.goto('/#/review/radiology/open');
    await serviceWorkerInControl(page);
    // A return visit: the viewer loads with the service worker in control, which keeps
    // what OHIF uses. "Make available offline" is never pressed.
    await page.reload();
    await waitForViewer(page);
    await page.getByRole('radio', { name: 'Examples' }).click();
    await shippedRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await page.getByRole('button', { name: 'Run the example model' }).click();
    const frame = await ohifFrame(page);
    await expect(frame.getByText(EXAMPLE_CT.model.label).first()).toBeVisible({ timeout: 120_000 });
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByText(/^Finished on (wasm|webgpu|webnn)/)).toBeVisible();

    await context.setOffline(true);
    try {
      // The model runs again offline.
      await page.getByRole('button', { name: /Run model on this series/ }).click();
      await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
      // The study opens again offline, in a fresh viewer document (same study: the viewer restarts).
      await page.getByRole('tab', { name: 'Open' }).click();
      await page.getByRole('radio', { name: 'Local' }).click();
      await page.evaluate(() => {
        const w = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]')!.contentWindow as unknown as Record<string, unknown>;
        w.__before = true;
      });
      page.once('dialog', (d) => void d.accept());
      // The app's own question (Close the open study?) is answered yes too (#234).
      await answerQuestions(page);
      // The same real CT, chosen as a local file this time.
      await dropFiles(page.getByTestId('image-dropzone'), [example(EXAMPLE_CT.repoPath.slice('examples/'.length))]);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]')!.contentWindow as unknown as {
                __before?: boolean;
                services?: { displaySetService: { getActiveDisplaySets(): Array<{ Modality?: string }> } };
              };
              return !w.__before && !!w.services?.displaySetService.getActiveDisplaySets().some((d) => d.Modality === 'CT');
            }),
          { timeout: 60_000 },
        )
        .toBe(true);
      await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
      await expect(study(page)).toContainText(EXAMPLE_CT.fileName);
      // Opened from disk it is the user's own study, no longer marked as the example.
      await expect(study(page)).not.toContainText('Example');
      await expect(page.getByText(CONNECT_ONCE)).toHaveCount(0);
      await expect(page.getByText(VIEWER_NOT_SAVED)).toHaveCount(0);
      await expect(page.getByText('Viewer not available offline')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    // An OHIF worker may try a part it never used online; the study still shows.
    expect(errors.filter((e) => !/importScripts.*\/ohif\//.test(e))).toEqual([]);
  });

  test('after a Home-only visit, the Foundation toy demo says to connect once, then works back online without a reload', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await expect(checklist(page)).toBeVisible();
    await serviceWorkerInControl(page);
    // The example models are in Library (adding them downloads nothing).
    await page.goto('/#/library/models?kind=foundation');
    const library = page.getByRole('main', { name: 'Library' });
    await library.getByRole('button', { name: 'Add the example models' }).click();
    await expect(library.getByRole('button', { name: 'Toy encoder A (toy demo)' })).toBeVisible();
    const picker = page.getByTestId('radiology-run-picker');
    const toy = picker.getByRole('button', { name: /^Toy encoder A \(toy demo\)/ });
    await context.setOffline(true);
    try {
      await page.goto('/#/review/radiology/run');
      await page.reload();
      const t0 = Date.now();
      await toy.click();
      await expect(picker.getByText(`Could not load Toy encoder A (toy demo): ${CONNECT_ONCE}`)).toBeVisible({ timeout: 20_000 });
      expect(Date.now() - t0).toBeLessThan(20_000);
    } finally {
      await context.setOffline(false);
    }
    // Back online, the same page loads the model runtime afresh: no reload needed.
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await toy.click();
    const emb = page.getByTestId('foundation-embedding-results');
    await expect(emb).toContainText('Toy encoder A (toy demo) 1.0.0 (fp32): 24 images, 16 dimensions', { timeout: 120_000 });
    await expect(picker.getByText(CONNECT_ONCE)).toHaveCount(0);
  });

  test('after "Make available offline", the example opens and the example model runs with no network', async ({
    page,
    context,
  }) => {
    await page.goto('/#/settings/storage');
    await serviceWorkerInControl(page);
    // Settings says what is missing and how much it downloads, before anything is fetched.
    const row = page.locator('#setting-offline');
    // The viewer's start page may already be kept from this visit: then it is "partly".
    await expect(row.getByTestId('offline-status')).toHaveText(
      /^Available offline: viewer (not yet|partly), model runtime not yet, foundation model runtime not yet$/,
    );
    await expect(row).toContainText(/Downloads (\d+ MB once|the remaining \d+ MB) from this app's own site/);
    await row.getByRole('button', { name: 'Make available offline' }).click();
    await expect(row.getByTestId('offline-status')).toHaveText('Available offline: viewer yes, model runtime yes, foundation model runtime yes', {
      timeout: 240_000,
    });
    await expect(row.getByRole('button', { name: 'Make available offline' })).toHaveCount(0);

    await context.setOffline(true);
    try {
      page.once('dialog', (d) => void d.accept());
      // The app's own question (Close the open study?) is answered yes too (#234).
      await answerQuestions(page);
      await page.goto('/#/radiology');
      await page.reload();
      await waitForViewer(page);
      await page.getByRole('tab', { name: 'Open' }).click();
      await page.getByRole('radio', { name: 'Examples' }).click();
      // Offline: the shipped example opens, the downloads say they need a connection.
      const downloads = page.getByRole('button', { name: /^Download and (open|load) / });
      await expect(downloads).toHaveCount(5);
      for (const b of await downloads.all()) await expect(b).toBeDisabled();
      await shippedRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
      await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
      await expect(study(page)).toContainText(EXAMPLE_CT.dimsText);
      await page.getByRole('button', { name: 'Run the example model' }).click();
      const frame = await ohifFrame(page);
      await expect(frame.getByText(EXAMPLE_CT.model.label).first()).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText('Example result. Not a clinical model.')).toBeVisible();
      const result = page.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) });
      await expect(result).toContainText(EXAMPLE_CT.model.voxelsText);
      await expect(result).toContainText(EXAMPLE_CT.model.volumeCell);
    } finally {
      await context.setOffline(false);
    }
  });
});
