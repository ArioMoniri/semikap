import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildCzi } from './fixtures/czi';

// A5: slide formats added. An OME-Zarr folder written by ome-zarr-py and a
// CZI whose subblocks are JPEG XR (jxrlib's encoder, lossless), both of real
// pixels of the example H&E section (CPTAC-COAD, CC BY 4.0); see
// scripts/build_ome_zarr_fixture.py and scripts/build_jpegxr_fixture.py.

test.use({ serviceWorkers: 'block' });

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showDirectoryPicker;
  });
  await page.goto('/#/review/pathology/open');
  await page.getByRole('radio', { name: 'Local' }).click();
  return errors;
}

/** Share of sampled viewer pixels that are tissue-coloured (pink or purple, not grey or black). */
async function tissueShare(page: Page): Promise<number> {
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view-loaded', 'true', { timeout: 30_000 });
  const png = await page.getByTestId('pathology-viewer').screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(c.width >> 2, c.height >> 2, c.width >> 1, c.height >> 1).data;
    let n = 0;
    let t = 0;
    for (let i = 0; i < d.length; i += 4 * 5) {
      n++;
      if (d[i]! > d[i + 1]! + 20 && d[i + 2]! > d[i + 1]! + 10) t++;
    }
    return t / n;
  }, png.toString('base64'));
}

for (const name of ['v04', 'v05']) test(`an OME-Zarr folder (${name}) opens with its levels and resolution, its chunks decoded under the page's CSP`, async ({ page }) => {
  const errors = await open(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open folder' }).click();
  await (await chooser).setFiles(join(process.cwd(), `tests/fixtures/pathology/ome-zarr/${name}.zarr`));
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText(`${name}.zarr`);
  await expect(meta).toContainText('256 × 192 px · 3 levels · 4.002 µm/px');
  await expect.poll(() => tissueShare(page)).toBeGreaterThan(0.2);
  expect(errors).toEqual([]);
});

test('a CZI with JPEG XR subblocks opens', async ({ page }) => {
  const errors = await open(page);
  const jxr = (n: string) => new Uint8Array(readFileSync(join(process.cwd(), `tests/fixtures/pathology/jpegxr/${n}.jxr`)));
  const czi = buildCzi({
    mpp: 0.25,
    subblocks: [
      { x: 0, y: 0, w: 128, h: 96, pixelType: 3, compression: 4, data: jxr('bgr24_a') },
      { x: 128, y: 0, w: 128, h: 96, pixelType: 3, compression: 4, data: jxr('bgr24_b') },
    ],
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: 'scan.czi', mimeType: 'application/octet-stream', buffer: Buffer.from(czi) });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('256 × 96 px');
  await expect.poll(() => tissueShare(page)).toBeGreaterThan(0.2);
  expect(errors).toEqual([]);
});
