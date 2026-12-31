import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Several models on one slide, a confidence layer and the regions to look at
 * first (issue #374), on the real example slide (CPTAC-COAD, IDC, CC BY 4.0)
 * with two real tissue models: the example's own (Apache 2.0, comes with the
 * app) and CxTissueSeg from the catalogue (Apache 2.0, 14 MB, read from
 * E2E_PATHO_MODELS or the temporary folder the catalogue spec downloads it to, served to the page at
 * its pinned huggingface.co URL; never committed).
 */

test.use({ serviceWorkers: 'block' });

const REV = '14d60366074bbd02a6adace63718cd4bf16da116';
const URL0 = `https://huggingface.co/conflux-xyz/cx-tissue-seg/resolve/${REV}/model.onnx`;
const SHA = '3a30565a64ebcee8fbac11eb794a534283965236d59961d08351329ed6061893';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

function model(): Buffer | null {
  for (const p of [join(process.env.E2E_PATHO_MODELS ?? '', 'cx-tissue-seg.onnx'), join(tmpdir(), 'tamias-e2e-models', 'cx-tissue-seg.onnx')]) {
    if (existsSync(p)) {
      const b = readFileSync(p);
      if (createHash('sha256').update(b).digest('hex') === SHA) return b;
    }
  }
  return null;
}

/** Overlay pixels by colour: red-ish, blue-ish, purple-ish (the confidence layer), any. */
async function overlay(page: Page) {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    const n = { any: 0, red: 0, blue: 0 };
    if (!c || c.width === 0) return n;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! === 0) continue;
      n.any++;
      if (d[i]! > d[i + 1]! + 60 && d[i]! > d[i + 2]! + 60) n.red++;
      if (d[i + 2]! > d[i]! + 60 && d[i + 2]! > d[i + 1]! + 30) n.blue++;
    }
    return n;
  });
}

test('two tissue models on the example: listed, confidence layer, regions to look at, agreement', async ({ page }) => {
  const bytes = model();
  test.skip(!bytes, 'the catalogue tissue model is not on this machine (run pathology-model-catalogue.spec first, or set E2E_PATHO_MODELS)');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(URL0, (r) =>
    r.fulfill({ status: 200, body: bytes!, headers: { 'content-length': String(bytes!.length), 'access-control-allow-origin': '*' } })
  );
  await page.goto('/#/review/pathology/open');
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).first().click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });

  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByRole('button', { name: /Get a model/ }).click();
  await panel(page).getByTestId('catalogue-cx-tissue-seg').getByTestId('catalogue-get').click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('CxTissueSeg', { timeout: 30_000 });
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).first().click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  await panel(page).getByRole('tab', { name: 'Run' }).click();

  const box = panel(page).getByTestId('pathology-runs');
  const list = box.getByTestId('runs-list').getByRole('listitem');
  await expect(list).toHaveCount(2);
  await expect(list.nth(0)).toContainText('Tissue mask (example model) 0.1.0');
  await expect(list.nth(1)).toContainText('CxTissueSeg tissue detection 14d6036 · 3a30565a');

  // Confidence layer of the latest run (the heatmap): drawn, and the Run step stays open.
  await box.getByTestId('runs-show-layer').click();
  await expect.poll(async () => (await overlay(page)).any, { timeout: 15_000 }).toBeGreaterThan(100);
  await expect(panel(page).getByRole('tab', { name: 'Run', selected: true })).toBeVisible();

  // The most uncertain regions inside the example model's tissue, stepped through.
  await box.getByTestId('runs-tissue').selectOption({ index: 1 });
  await box.getByTestId('runs-find').click();
  await expect(box.getByTestId('runs-region-at')).toContainText(/\d+ regions, best first/);
  await box.getByTestId('runs-next').click();
  await expect(box.getByTestId('runs-region-at')).toContainText(/Region 1 of \d+, score 0\.\d{3}/);
  await box.getByTestId('runs-next').click();
  await expect(box.getByTestId('runs-region-at')).toContainText(/Region 2 of/);

  // Agreement of the two models.
  await box.getByTestId('runs-compare-go').click();
  const cmp = box.getByTestId('runs-comparison');
  await expect(cmp).toContainText(/cells of 10 × 10 px compared \(positive or not\): agreement 0\.\d{3}, Cohen's kappa 0\.\d{3}/);
  const text = await cmp.innerText();
  const agreement = Number(text.match(/agreement (0\.\d+)/)![1]);
  const kappa = Number(text.match(/kappa (0\.\d+)/)![1]);
  expect(agreement).toBeGreaterThan(0.85);
  expect(kappa).toBeGreaterThan(0.7);
  await expect.poll(async () => { const o = await overlay(page); return o.red + o.blue; }, { timeout: 15_000 }).toBeGreaterThan(50);
  // Re-showing a run does not add one.
  await list.nth(0).getByRole('button', { name: 'Show' }).click();
  await expect(list).toHaveCount(2);
  expect(errors).toEqual([]);
});
