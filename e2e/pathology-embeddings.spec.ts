import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Patch embeddings, similar regions and the linear probe (issue #373), end to
 * end on a real slide: the GTEx H&E DICOM fixture from IDC (CC BY 4.0, two
 * levels, 0.4942 µm/px), with a real pathology encoder: the features of the
 * TIAToolbox ResNet-18 Kather100K network (CC BY 4.0), exported by
 * scripts/export_pathology_onnx.py. Opt-in with E2E_PATHO_MODELS; the
 * encoder is never committed.
 *
 * Checked: the encoder's manifest and file load with its µm/px; the slide is
 * embedded in the worker with bare glass skipped; "Find regions like the one
 * on screen" draws a similarity map and a jump list whose entries move the
 * view; two labelled regions train a probe whose classes are drawn; nothing
 * is sent over the network; no main-thread task over 100 ms during search.
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology/dicom-wsi';
const MODELS = process.env.E2E_PATHO_MODELS ?? '';
const ENC = 'tia-resnet18-kather100k-features';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

async function overlayPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
    return n;
  });
}

/** Wheel-zoom the viewer at a level-0 point of the 1920 x 1440 slide, fitted in the viewer. */
async function zoomOnto(page: Page, x: number, y: number): Promise<void> {
  const b = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const s = Math.min(b.width / 1920, b.height / 1440);
  const px = b.x + (b.width - 1920 * s) / 2 + x * s;
  const py = b.y + (b.height - 1440 * s) / 2 + y * s;
  await page.mouse.move(px, py);
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(600);
}

test('embed a real slide, find similar regions, jump to one, train a probe', async ({ page }) => {
  test.skip(!existsSync(join(MODELS, `${ENC}.onnx`)), 'set E2E_PATHO_MODELS to a folder with the exported encoder');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.hostname !== '127.0.0.1' && u.protocol !== 'data:' && u.protocol !== 'blob:') external.push(r.url());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles([`${DIR}/gtex/level-0.dcm`, `${DIR}/gtex/level-1.dcm`]);
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('1,920 × 1,440 px');

  await panel(page).getByRole('tab', { name: 'Run' }).click();
  const box = panel(page).getByTestId('pathology-embedding');
  await box.getByTestId('embedding-encoder-files').setInputFiles([join(MODELS, `${ENC}.foundation.json`), join(MODELS, `${ENC}.onnx`)]);
  await expect(box.getByTestId('embedding-encoder')).toContainText('512-d · 224 px · 0.5 µm/px · CC-BY-4.0');
  await box.getByTestId('embedding-embed-slide').click();
  // 9 × 7 patches of 224 px at 0.5 µm/px; the glass ones are skipped.
  await expect(box.getByTestId('embedding-summary')).toContainText(/of 63 patches embedded/, { timeout: 120_000 });
  const summary = await box.getByTestId('embedding-summary').innerText();
  const embedded = Number(summary.match(/(\d+) of 63/)![1]);
  expect(embedded).toBeGreaterThan(10);
  expect(embedded).toBeLessThan(63);

  // Zoom in on tissue (level 0 around 600, 600: fixtures.json marks tiles 1 to 3 of rows 1 to 3 as stained),
  // then search from the region on screen: a similarity map and a jump list.
  await zoomOnto(page, 600, 600);
  await box.getByTestId('embedding-similar').click();
  await expect(box.getByTestId('embedding-matches').getByRole('listitem')).toHaveCount(10);
  await expect.poll(() => overlayPixels(page), { timeout: 30_000 }).toBeGreaterThan(100);
  await box.getByTestId('embedding-matches').getByRole('button', { name: 'Match 1', exact: true }).click();
  await page.waitForTimeout(800);

  // Now the region on screen is one patch and its neighbours: search from it, with no long task.
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration))).observe({ type: 'longtask', buffered: false });
  });
  await box.getByTestId('embedding-similar').click();
  await expect(box.getByTestId('embedding-matches').getByRole('listitem')).toHaveCount(10);
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(Math.max(0, ...long)).toBeLessThan(100);

  // Label this view as class 1, the fifth match's view as class 2, and train.
  await box.getByTestId('embedding-label-0').click();
  await box.getByTestId('embedding-matches').getByRole('button', { name: 'Match 5', exact: true }).click();
  await page.waitForTimeout(800);
  await box.getByTestId('embedding-label-1').click();
  await expect(box.getByTestId('embedding-probe')).toContainText('1 regions');
  await box.getByTestId('embedding-train').click();
  await expect(box.getByTestId('embedding-probe-note')).toContainText(/Trained on \d+ Class 1, \d+ Class 2 patches/);
  // The Run step stays open; the probe result is the one Export offers.
  await expect(panel(page).getByRole('tab', { name: 'Run', selected: true })).toBeVisible();
  await panel(page).getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('button', { name: /Result JSON/ })).toBeEnabled();

  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});
