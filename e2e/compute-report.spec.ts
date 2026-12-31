/**
 * Where each kind of model ran, in plain words (issue #40): Settings › Compute and the status bar.
 * This headless Chromium grants no WebGPU adapter, so the shipped example model runs on the CPU
 * (WebAssembly) and both places say why. The desktop app's native providers are checked by hand
 * (the Mac and Windows test scripts in the pull request) and in tests/where-models-run.test.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { waitForViewer } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });

test('Settings › Compute and the status bar say where each kind of model ran, and why', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/#/settings/compute');
  const card = page.getByTestId('graphics-card');
  await expect(card).toHaveText('Not available: models run on the CPU');
  // One line until Show: none has run yet in this window; Show lists every kind.
  await expect(page.getByTestId('models-summary')).toHaveText('Models: none run yet in this window');
  await page.locator('#setting-gpu').getByRole('button', { name: 'Show' }).click();
  for (const k of ['Segmentation', 'Detection', 'SAM', 'Pathology', 'Foundation models', 'Vision-language']) {
    await expect(page.getByText(`${k}: not run yet`, { exact: true })).toBeVisible();
  }
  // Before any run a browser shows no per-model item: the first item already says CPU or graphics card.
  await expect(statusBar(page).getByTestId('model-runtime')).toHaveCount(0);

  await page.goto('/#/radiology/model');
  await waitForViewer(page);
  const runSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Run', exact: true }) });
  await runSection.getByRole('button', { name: 'Try with example data' }).click();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Run model on this series' }).click();
  // A finished run opens Export.
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 180_000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(page.getByText(/^Finished on wasm/)).toBeVisible();

  const item = statusBar(page).getByTestId('model-runtime');
  await expect(item).toHaveText('Segmentation: CPU, because the graphics card was not available');
  // The technical detail is in the tooltip.
  const title = await item.locator('xpath=ancestor::*[@title][1]').getAttribute('title');
  expect(title).toMatch(/WASM, \d+ threads?/);
  expect(title).toMatch(/Nothing leaves this computer/);

  await page.goto('/#/settings/compute');
  await expect(page.getByTestId('models-summary')).toHaveText('Models: 1 on the CPU');
  await page.locator('#setting-gpu').getByRole('button', { name: 'Show' }).click();
  await expect(page.getByTestId('model-backend-segmentation')).toHaveText('Segmentation: CPU, because the graphics card was not available');
  await expect(page.getByTestId('model-backend-sam')).toHaveText('SAM: not run yet');
});

test('Graphics card: Off keeps models on the CPU, and the status bar says why', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/#/settings/compute');
  // The choice is behind Show, with the list of model kinds.
  await page.locator('#setting-gpu').getByRole('button', { name: 'Show' }).click();
  const choice = page.getByRole('radiogroup', { name: 'Use the graphics card' });
  await choice.getByRole('radio', { name: 'Off (CPU only)' }).click();
  await expect(page.getByTestId('models-summary')).toContainText('Turned off: models run on the CPU');
  await page.goto('/#/radiology/model');
  await waitForViewer(page);
  const runSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Run', exact: true }) });
  await runSection.getByRole('button', { name: 'Try with example data' }).click();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Run model on this series' }).click();
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 180_000 });
  await expect(statusBar(page).getByTestId('model-runtime')).toHaveText('Segmentation: CPU, because the graphics card is turned off in Settings');
  // Back to automatic: kept across a reload.
  await page.goto('/#/settings/compute');
  await page.locator('#setting-gpu').getByRole('button', { name: 'Show' }).click();
  await expect(choice.getByRole('radio', { name: 'Off (CPU only)' })).toHaveAttribute('aria-checked', 'true');
  await choice.getByRole('radio', { name: 'When available' }).click();
  await expect(page.getByTestId('models-summary')).not.toContainText('Turned off');
});
