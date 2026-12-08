import { expect, test, type Browser, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dropFiles, example, ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Screenshots of the app in use, for README.md. Opt-in: run with
 *   UPDATE_README_SCREENSHOTS=1 npm run e2e -- e2e/readme-screenshots.spec.ts
 * They use only the bundled examples, so no patient data ends up in the repo.
 */

test.skip(process.env.UPDATE_README_SCREENSHOTS !== '1', 'set UPDATE_README_SCREENSHOTS=1 to regenerate');

const VIEWPORT = { width: 1440, height: 900 };
const OUT = join('docs', 'assets', 'screenshots');

async function newPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'dark' });
  await context.addInitScript(() => localStorage.setItem('tamias-theme', 'dark'));
  return context.newPage();
}

async function save(page: Page, name: string): Promise<void> {
  // The one-off "ready to work offline" notice is not part of the screen being shown.
  const notice = page.getByRole('button', { name: /^(Dismiss|Close)/ }).filter({ hasNot: page.locator('[disabled]') });
  for (const b of await notice.all()) if (await b.isVisible()) await b.click().catch(() => undefined);
  // Let fonts and the last chart transition settle.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  writeFileSync(join(OUT, name), await page.screenshot({ type: 'png' }));
}

async function openBenchmarkPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Benchmark' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test('radiology: CT with a model segmentation', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await page.getByRole('tab', { name: 'Model' }).click();
  await dropFiles(page.getByTestId('model-dropzone'), [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
  // CT_AVM is scaled 0–563; a narrower window shows the vessels against soft tissue.
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cs = (window as any).cornerstone;
    for (const engine of cs.getRenderingEngines()) {
      for (const vp of engine.getViewports()) {
        vp.setProperties({ voiRange: { lower: 20, upper: 220 } });
        vp.render();
      }
    }
  });
  await (await ohifFrame(page)).locator('canvas').first().hover();
  await save(page, 'readme-radiology.png');
});

test('benchmark: paired comparison of models on the same cases', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/benchmark');
  await openBenchmarkPage(page, 'Import results');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles('examples/results/segmentation-results.csv');
  await expect(page.getByText(/Imported \d+ rows/)).toBeVisible();
  await openBenchmarkPage(page, 'Leaderboard');
  await expect(page.getByRole('table', { name: 'Model ranking' })).toBeVisible();
  await save(page, 'readme-benchmark.png');
});

test('monitoring: AI vs reader agreement over time', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/monitor/agreement');
  await expect(page.getByRole('heading', { name: 'Agreement', level: 1 })).toBeVisible();
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles('examples/monitoring/sample.ndjson');
  await expect(panel).toContainText(/\d+ exams/);
  await save(page, 'readme-monitoring.png');
});
