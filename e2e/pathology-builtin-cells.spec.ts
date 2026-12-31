import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { buildPyramidalOmeTiff } from './fixtures/ome-tiff';

/**
 * The built-in cells and IHC bins (#C2) on a real IHC image: a 192 × 192 px
 * crop of LyNSeC 1 image 163 (lymphoma, haematoxylin-DAB, 40×, CC BY 4.0,
 * tests/fixtures/pathology-lynsec/), written at test time as an OME-TIFF of
 * 0.25 µm per pixel. The cells run in a worker; the counts per bin and the
 * excluded cells are shown, the cells are drawn by bin, and the GeoJSON
 * file has one point per cell. On the example section (4 µm per pixel) the
 * tool says nuclei need a finer slide.
 */

test.use({ serviceWorkers: 'block' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

function lynsecTiff(): Buffer {
  const rgb = gunzipSync(readFileSync('tests/fixtures/pathology-lynsec/163.rgb.gz'));
  const S = 192;
  return Buffer.from(
    buildPyramidalOmeTiff({
      width: S,
      height: S,
      levels: 1,
      tileSize: 64,
      mpp: 0.25,
      pixel: (x, y) => {
        const i = (Math.min(S - 1, y) * S + Math.min(S - 1, x)) * 3;
        return [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
      },
    }),
  );
}

async function openPathology(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  return errors;
}

async function cellsSection(page: Page) {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  const tools = panel(page).getByTestId('pathology-builtin-tools');
  await tools.getByRole('button', { name: 'Cells and IHC' }).click();
  return tools.getByTestId('baseline-cells');
}

async function overlayPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! !== 0) n++;
    return n;
  });
}

test('finds and bins the cells of a real IHC image, draws them and saves them', async ({ page }) => {
  const errors = await openPathology(page);
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).first().click();
  await (await chooser).setFiles({ name: 'ihc.ome.tif', buffer: lynsecTiff(), mimeType: 'application/octet-stream' });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('0.250 µm/px');

  const cells = await cellsSection(page);
  await cells.getByRole('button', { name: 'Find cells in view' }).click();
  const summary = cells.getByTestId('cells-summary');
  await expect(summary).toBeVisible();
  const text = (await summary.textContent())!.replace(/\s+/g, ' ');
  // The crop has 37 annotated nuclei, 13 of them positive (some cut by its edge).
  const m = /Cells counted\s*(\d+)/.exec(text);
  expect(m).not.toBeNull();
  const n = Number(m![1]);
  expect(n).toBeGreaterThan(15);
  expect(n).toBeLessThan(60);
  expect(text).toMatch(/Excluded\s*\d+ \(\d+ too small, \d+ too large\)/);
  const pos = /1\+ or more\s*(\d+) \(([\d.]+)%\)/.exec(text);
  expect(pos).not.toBeNull();
  expect(Number(pos![2])).toBeGreaterThan(10);
  expect(Number(pos![2])).toBeLessThan(70);
  await expect.poll(() => overlayPixels(page)).toBeGreaterThan(500);
  await cells.getByRole('checkbox', { name: 'Show the cells on the slide' }).uncheck();
  await expect.poll(() => overlayPixels(page)).toBe(0);

  const download = page.waitForEvent('download');
  await cells.getByRole('button', { name: 'Save cells (GeoJSON)' }).click();
  const d = await download;
  const fc = JSON.parse(readFileSync((await d.path())!, 'utf8')) as { features: { geometry: { coordinates: number[] }; properties: { classification: { name: string } } }[] };
  const names = new Set(fc.features.map((f) => f.properties.classification.name));
  for (const x of names) expect(['Positive', 'Negative', 'Excluded']).toContain(x);
  expect(fc.features.filter((f) => f.properties.classification.name !== 'Excluded')).toHaveLength(n);
  for (const f of fc.features) {
    expect(f.geometry.coordinates[0]).toBeGreaterThanOrEqual(0);
    expect(f.geometry.coordinates[0]).toBeLessThanOrEqual(192);
  }
  expect(errors).toEqual([]);
});

test('says the example section is too coarse for nuclei', async ({ page }) => {
  const errors = await openPathology(page);
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');
  const cells = await cellsSection(page);
  await cells.getByRole('button', { name: 'Find cells in view' }).click();
  await expect(cells.getByRole('alert')).toHaveText('Nuclei need 1 µm per pixel or finer; this slide has 4.00.');
  expect(errors).toEqual([]);
});
