import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * The examples that ship with the app (UX spec §4: the Get started tour runs
 * offline). Steps 1 and 2 of the checklist (open the synthetic CT, run the
 * example model) and the Foundation toy demo must work with no host but the
 * app's own: every request to another origin is refused and recorded.
 * The second test goes fully offline after the service worker has installed.
 */

const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });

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

test.describe('with no host but the app', () => {
  // Requests a service worker makes are not routed; without it every request is seen.
  test.use({ serviceWorkers: 'block' });
  test.setTimeout(240_000);

  test('Get started: open the example study and run the example model', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(checklist(page)).toContainText('0 of 5');

    // Step 1's Start lands on Data › Examples with the bundled example's Open button focused.
    await checklist(page).getByRole('button', { name: 'Start' }).click();
    await waitForViewer(page);
    const open = page.getByRole('button', { name: 'Open the example' });
    await expect(open).toBeFocused();
    await expect(page.getByRole('region', { name: 'Example that comes with the app' })).toContainText(
      'Not from a patient'
    );
    await open.click();
    await expect(study(page)).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });
    await expect(study(page)).toContainText('112 × 112 × 56');
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // Next step: run the example model; the mask appears as an OHIF segmentation.
    const run = page.getByRole('button', { name: 'Run the example model' });
    await expect(run).toBeVisible();
    await expect(page.getByText('Example model: threshold demo. It marks voxels over 150 HU')).toBeVisible();
    await run.click();
    await expect(frame.getByText('over_150_HU').first()).toBeVisible({ timeout: 120_000 });
    // A finished run opens Export; the run itself said where it ran.
    await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Model' }).click();
    await expect(page.getByText(/^Finished on (wasm|webgpu|webnn)/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Run model on this series/ })).toBeEnabled();

    // Home: steps 1 and 2 are done.
    await page.goto('/#/home');
    await expect(checklist(page)).toContainText('2 of 5');
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Run panel: "Try with example data" opens the study and loads the model', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    await page.goto('/#/radiology/model');
    await waitForViewer(page);
    const runSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Run', exact: true }) });
    await runSection.getByRole('button', { name: 'Try with example data' }).click();
    await expect(study(page)).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled();
    await expect(run).toBeFocused();
    expect(external).toEqual([]);
  });

  test('Foundation: "Try with example data" embeds the toy images and benchmarks the toy encoders', async ({
    page,
    context,
    baseURL,
  }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    await page.goto('/#/models/foundation');
    const models = page.getByRole('region', { name: 'Models and runs' });
    await models.getByRole('button', { name: 'Try with example data' }).click();
    const emb = page.getByTestId('foundation-embedding-results');
    await expect(emb).toContainText('Toy encoder A 1.0.0 (fp32): 24 images, 16 dimensions', { timeout: 60_000 });
    await expect(emb.locator('tbody tr')).toHaveCount(24);
    await expect(models.getByText('Toy demo: tiny made-up encoders on 24 synthetic images.')).toBeVisible();
    await expect(page.getByTestId('foundation-loaded-models')).toContainText('toy demo');

    // The benchmark's own example loads both toy encoders and compares them at once.
    await page.getByTestId('foundation-loaded-models').getByRole('button', { name: /^Unload/ }).click();
    const bench = page.getByRole('region', { name: 'Benchmark' });
    await bench.getByRole('button', { name: 'Try with example data' }).click();
    const results = page.getByTestId('foundation-bench-encoder-results');
    await expect(results).toContainText('24 images, 3 classes (central, left, upper)', { timeout: 60_000 });
    await expect(results).toContainText('Toy demo');
    // Leave-one-out kNN accuracy of encoder A, as in e2e/foundation.spec.ts.
    await expect(results.getByTestId('foundation-bench-knn').first()).toHaveText('0.917');
    await expect(page.getByTestId('foundation-bench-pairs').locator('tbody tr')).toHaveCount(1);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test('offline after one visit: the example opens and the example model runs from the service worker cache', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  // The service worker has installed (precache done) and controls the page.
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
      timeout: 60_000,
    })
    .toBe(true);
  // The bundled study is in the precache from the first visit.
  const precached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      if (!name.startsWith('workbox-precache')) continue;
      for (const r of await (await caches.open(name)).keys()) urls.push(r.url);
    }
    return urls;
  });
  expect(precached.some((u) => /\/assets\/synthetic_ct\.nii-[\w-]+\.gz/.test(u))).toBe(true);
  // The first load was not under the service worker yet: load again so the viewer is cached.
  await page.reload();
  await waitForViewer(page);

  // One online pass caches what the viewer and the model runtime load on first use.
  const openAndRun = async () => {
    await page.getByRole('tab', { name: 'Data' }).click();
    await page.getByRole('radio', { name: 'Examples' }).click();
    await page.getByRole('button', { name: 'Open the example' }).click();
    await expect(study(page)).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });
    await expect(study(page)).toContainText('112 × 112 × 56');
    await page.getByRole('button', { name: 'Run the example model' }).click();
    const frame = await ohifFrame(page);
    await expect(frame.getByText('over_150_HU').first()).toBeVisible({ timeout: 120_000 });
  };
  await openAndRun();

  // Then the network goes away: reload, open and run again.
  await context.setOffline(true);
  try {
    page.once('dialog', (d) => void d.accept());
    await page.reload();
    await waitForViewer(page);
    await openAndRun();
  } finally {
    await context.setOffline(false);
  }
});
