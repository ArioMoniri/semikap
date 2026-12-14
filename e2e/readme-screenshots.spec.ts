import { expect, test, type Browser, type Frame, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addModelInReview, addModelSheet, dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Screenshots of the app in use, for README.md. Opt-in: run after `npm run build` with
 *   UPDATE_README_SCREENSHOTS=1 npm run e2e -- e2e/readme-screenshots.spec.ts
 * Light theme, 1440 × 900 at 2× pixel density. Every image shown is a real,
 * public, de-identified one from examples/ (the chest CT and the head and neck
 * CT angiogram, the colon slide); tables use the made-up example results that
 * come with the app. No patient data ends up in the repo, and every request
 * that leaves the app's origin is refused.
 */

test.skip(process.env.UPDATE_README_SCREENSHOTS !== '1', 'set UPDATE_README_SCREENSHOTS=1 to regenerate');

const VIEWPORT = { width: 1440, height: 900 };
const OUT = join('docs', 'assets', 'screenshots');

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: its one-off "ready to work offline" notice is not part of any screen shown here.
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'light', serviceWorkers: 'block' });
  await context.addInitScript(() => localStorage.setItem('tamias-theme', 'light'));
  // Offline only: nothing in these pictures may come from the network.
  await context.route(/^(https?|wss?):/, (route) => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort('internetdisconnected');
  });
  return context.newPage();
}

/** Notices ("Added … to Library.") are not part of the screen being shown. */
async function dismissNotices(page: Page): Promise<void> {
  const dismiss = page.getByRole('status').getByRole('button', { name: 'Dismiss', exact: true });
  for (let i = 0; i < 10 && (await dismiss.count()) > 0; i++) await dismiss.first().click();
}

async function save(page: Page, name: string): Promise<void> {
  await dismissNotices(page);
  // No error anywhere on the page.
  await expect(page.getByRole('alert')).toHaveCount(0);
  // Nothing may still be loading.
  await expect(page.getByText(/Loading|Checking the files/)).toHaveCount(0);
  await expect(page.locator('.animate-spin:visible')).toHaveCount(0);
  // Let fonts and the last chart transition settle; no caret in the picture.
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, VIEWPORT.height - 1);
  await page.waitForTimeout(600);
  writeFileSync(join(OUT, name), await page.screenshot({ type: 'png' }));
}

/** Scroll the page's own scroller so `target` starts just below the top bar, or ends just above the status bar. */
async function scrollTo(target: Locator, edge: 'start' | 'end'): Promise<void> {
  await target.evaluate((el, at) => {
    el.scrollIntoView({ block: at });
    let p = el.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    p?.scrollBy(0, at === 'start' ? -40 : 40);
  }, edge);
}

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

test('home', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/home');
  const home = page.getByRole('main', { name: 'Home' });
  await expect(home.getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
  await save(page, 'readme-home.png');
});

/** Set the window of every viewport (OHIF's own VOI), so the picture shows soft tissue or vessels. */
async function setWindow(frame: Frame, lower: number, upper: number): Promise<void> {
  await frame.evaluate(
    ([lo, hi]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cs = (window as any).cornerstone;
      for (const engine of cs.getRenderingEngines()) {
        for (const vp of engine.getViewports()) {
          vp.setProperties({ voiRange: { lower: lo, upper: hi } });
          vp.render();
        }
      }
    },
    [lower, upper]
  );
}

test('radiology: the real chest CT with a model segmentation and its label volumes', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  // examples/real/chest_ct.nii.gz: Lung-PET-CT-Dx via IDC, CC BY 4.0 (examples/real/README.md).
  await dropFiles(page.getByTestId('image-dropzone'), [{ ...example('real/chest_ct.nii.gz'), name: 'chest_ct.nii.gz' }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
  await page.getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText(/updating/i)).toHaveCount(0, { timeout: 30_000 });
  // Soft-tissue window (W 400, L 40 HU).
  await setWindow(frame, -160, 240);
  await save(page, 'readme-radiology.png');
});

test('radiology: the head and neck CT angiogram, matching a model\'s labels to a label list', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  const list = 'Brain AVM (CT angiography)';
  await page.goto('/#/library/labels');
  await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name: list }).click();
  await expect(page.getByRole('table', { name: 'Label lists' }).getByRole('row', { name: /Brain AVM/ })).toContainText('Review and Evaluate');
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('label-mapping/vessel_bands.onnx'), example('label-mapping/vessel_bands.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  // CT_AVM is scaled 0 to 563; a narrower window shows the vessels against soft tissue.
  await setWindow(frame, 20, 220);
  // Before the sheet opens: a modal sheet keeps clicks off the notices.
  await dismissNotices(page);
  await run.click();
  await expect(page.getByRole('dialog', { name: 'Match labels' })).toBeVisible();
  await save(page, 'readme-label-mapping.png');
});

test('pathology: the real example slide with the tissue-mask model', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await newPage(browser);
  await page.goto('/#/review/pathology/open');
  const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
  await viewer.getByRole('button', { name: 'Open the example' }).click();
  const panel = page.getByRole('complementary', { name: 'Pathology panel' });
  const row = panel.getByTestId('example-row');
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');
  await row.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  await panel.getByRole('tab', { name: 'Open' }).click();
  await expect(row).toContainText('The tissue mask is drawn on the slide in green.');
  await save(page, 'readme-pathology.png');
});

test('evaluate: a saved comparison of two models on the same cases', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/new/review?example=segmentation');
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toBeVisible();
  await save(page, 'readme-comparison.png');
});

test('evaluate: the Leaderboard with the example results', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();
  await expect(page.getByRole('region', { name: 'Answer' }).getByTestId('verdict-sentence')).toBeVisible();
  // The verdict is in the comparison picture; here, the runs, the ranking and the paired test.
  await scrollTo(page.getByText('Segmentation runs', { exact: true }), 'start');
  await save(page, 'readme-leaderboard.png');
});

test('evaluate: readers vs AI with the example reads', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup(page).getByRole('button', { name: 'Use the example reads' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Reads to compare' })).toBeVisible();
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup(page).getByRole('checkbox', { name: /^Example AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.getByTestId('readers-sentence')).toBeVisible();
  await expect(summary.getByTestId('readers-range')).toBeVisible();
  await save(page, 'readme-readers.png');
});

test('monitor: a deployed model with the sample records', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel).toContainText('200 exams');
  await expect(panel.getByRole('img', { name: /Agreement vs month/ })).toBeVisible();
  // The measures, then the chart over time with its values by month, whole.
  await scrollTo(panel.getByRole('cell', { name: '2024-06', exact: true }).first(), 'end');
  await save(page, 'readme-monitor.png');
});

test('library: models with their model card', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/library/models');
  const library = page.getByRole('main', { name: 'Library' });
  await expect(library.getByText('No models yet')).toBeVisible();
  const models: [string, string, string?, string?][] = [
    ['liver_vessel_band', 'Liver Vessel Band'],
    ['avm_vessel_bandpass', 'AVM Vessel Band-Pass'],
    [
      'threshold_seg',
      'Intensity-Threshold-Test',
      'A toy model for trying the app: marks bright voxels in a CT volume.',
      'Not trained on data. Its output means nothing clinically.',
    ],
  ];
  for (const [file, name, intendedUse, limitations] of models) {
    await page.getByTestId('library-add').first().click();
    const sheet = addModelSheet(page);
    await expect(sheet).toBeVisible();
    await dropFiles(sheet.getByTestId('model-dropzone'), [example(`${file}.onnx`), example(`${file}.json`)]);
    const add = sheet.getByTestId('add-model-save');
    await expect(add).toHaveText('Add to Library', { timeout: 30_000 });
    if (intendedUse && limitations) {
      await sheet.getByRole('button', { name: 'Model card details (optional)' }).click();
      await sheet.getByLabel('Intended use').fill(intendedUse);
      await sheet.getByLabel('Limitations').fill(limitations);
    }
    await add.click();
    await expect(sheet).toBeHidden({ timeout: 30_000 });
    await expect(library.getByTestId('library-row').filter({ hasText: name })).toHaveCount(1);
  }
  await library.getByTestId('library-row').filter({ hasText: 'Intensity-Threshold-Test' }).getByRole('button', { name: 'Intensity-Threshold-Test' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByTestId('model-details')).toBeVisible();
  const card = details.getByRole('button', { name: 'Intended use and limitations' });
  if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click();
  await expect(details).toContainText('Not trained on data.');
  await save(page, 'readme-library.png');
});

test('command palette', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  await field.fill('compare');
  await page.waitForTimeout(300);
  // Keep the caret: the palette is the screen here, so save without blurring it.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  writeFileSync(join(OUT, 'readme-palette.png'), await page.screenshot({ type: 'png' }));
});
