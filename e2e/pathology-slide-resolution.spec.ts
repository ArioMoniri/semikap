import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { buildPyramidalOmeTiff } from './fixtures/ome-tiff';
import { realSlide } from './fixtures/real-slide';

/**
 * Issue #262 end to end. The slide is the real example H&E section (CPTAC-COAD,
 * IDC, CC BY 4.0, 2560 x 1024 px, really 4 µm/px) written as a pyramidal TIFF
 * at 72 dpi, the default image programs write, with a "macro" image (the
 * section shrunk to 125 x 50 px, the slide's own aspect ratio) and a label
 * tagged as one. Its file name looks like an accession number.
 *
 * The 72 dpi is not taken as 352.8 µm/px: the Run step says why and asks for
 * the value. The value entered is what the model run uses. Neither extra image
 * becomes a zoom level, and the exports carry a neutral name.
 */

test.use({ serviceWorkers: 'block' });

const NAME = 'S24-012345_A1.tif';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

async function slideTiff(): Promise<Buffer> {
  const real = await realSlide();
  return Buffer.from(
    buildPyramidalOmeTiff({
      width: real.width,
      height: real.height,
      levels: 3,
      factor: 2,
      tileSize: 256,
      layout: 'ifd-chain',
      mpp: null,
      pixel: real.pixel,
      resolution: { x: 72, y: 72, unit: 2 },
      associated: [
        { width: 125, height: 50, pixel: real.shrunk(125, 50) },
        { width: 160, height: 64, pixel: real.shrunk(160, 64), description: 'label 160x64' },
      ],
    })
  );
}

test('a 72 dpi slide asks for its resolution, and the run uses the value entered', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const tiff = await slideTiff();

  // The example first: it loads the example model (tissue mask at 4 µm/px).
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(panel(page).getByTestId('example-row').getByRole('button', { name: 'Run on whole slide' })).toBeFocused({
    timeout: 10_000,
  });

  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: NAME, buffer: tiff, mimeType: 'image/tiff' });
  // On screen while it is open: its name, three levels (no macro, no label), no resolution.
  await expect(slideMeta(page)).toContainText(NAME);
  await expect(slideMeta(page)).toContainText('2,560 × 1,024 px · 3 levels · resolution unknown');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByText('L2: 640 × 256 px')).toBeVisible();
  await expect(page.getByText(/^L3:/)).toHaveCount(0);

  await panel(page).getByRole('tab', { name: 'Run' }).click();
  const box = panel(page).getByTestId('pathology-mpp');
  await expect(box).toContainText('The file says 72 dpi (352.8 µm/px). That is a default of the program that saved it');
  const run = panel(page).getByRole('button', { name: 'Run on whole slide' });
  await expect(run).toBeDisabled();
  await panel(page).getByLabel('Resolution').fill('4');
  await panel(page).getByRole('button', { name: 'Apply' }).click();
  await expect(slideMeta(page)).toContainText('4.000 µm/px (≈ 2.5× objective, entered by you)');
  await expect(box).toContainText('Scan resolution 4.0000 µm/px, entered by you.');

  await run.click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Result JSON/ }).click();
  const json = await download;
  expect(json.suggestedFilename()).toMatch(/^slide-[0-9a-f]{12}__Tissue_mask/);
  const text = readFileSync((await json.path())!).toString('utf8');
  expect(text).not.toMatch(/012345|S24/);
  const sidecar = JSON.parse(text);
  expect(sidecar.slide.name).toMatch(/^slide-[0-9a-f]{12}$/);
  expect(sidecar.slide.mpp).toEqual({ x: 4, y: 4, source: 'manual' });
  // At 4 µm/px the model's grid is the slide's own: 2560 x 1024. At 352.8 it would be 29 x 12.
  expect([sidecar.result.width, sidecar.result.height]).toEqual([2560, 1024]);
  expect(sidecar.result.mpp).toBe(4);
  // The pixels are the example's: about the share of tissue the example run finds (35.9 %).
  const counts = sidecar.result.labelCounts as Record<string, number>;
  const tissue = (counts['1'] ?? 0) / (2560 * 1024);
  expect(tissue).toBeGreaterThan(0.35);
  expect(tissue).toBeLessThan(0.37);
  expect(errors).toEqual([]);
});
