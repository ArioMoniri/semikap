import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Issue #282 end to end. The slide is tests/fixtures/pathology/colon_aniso_4x8.tif:
 * a crop of the real example H&E section (CPTAC-COAD, IDC, CC BY 4.0) with every
 * two rows averaged into one, so a pixel is 4 µm across and 8 µm down, as its
 * TIFF resolution tags and its sidecar say.
 *
 * The screen shows both values, a ruler drawn down the slide reads the y
 * resolution, and a run with the example's 4 µm/px tissue model gives a grid
 * twice as tall as the slide, with the JSON saying what each axis used.
 */

test.use({ serviceWorkers: 'block' });

const FIXTURE = 'tests/fixtures/pathology/colon_aniso_4x8.tif';
const sidecar = JSON.parse(readFileSync('tests/fixtures/pathology/colon_aniso_4x8.json', 'utf8')) as {
  mpp: { x: number; y: number };
  width: number;
  height: number;
};
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

/** Level-0 pixel under the cursor, read from the probe readout. */
async function probeAt(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const text = await page.getByRole('status', { name: 'Cursor position' }).innerText();
  const m = /(-?\d+), (-?\d+) px/.exec(text);
  if (!m) throw new Error(`no probe reading in "${text}"`);
  return [Number(m[1]), Number(m[2])];
}

/** The ruler's length in µm. */
function micronsOf(text: string): number {
  const m = /^([\d.]+) (mm|µm)$/.exec(text.trim());
  if (!m) throw new Error(`no length in "${text}"`);
  return Number(m[1]) * (m[2] === 'mm' ? 1000 : 1);
}

test('a slide with non-square pixels: both values shown, the ruler and the run use each axis', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.RATE ?? 4) });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();

  // The example first: it loads the example model (tissue mask at 4 µm/px).
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(panel(page).getByTestId('example-row').getByRole('button', { name: 'Run on whole slide' })).toBeFocused({
    timeout: 10_000,
  });

  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles(FIXTURE);
  await expect(slideMeta(page)).toContainText('384 × 256 px · 1 level · 4.000 × 8.000 µm/px (≈ 1.7× objective, from the slide file)');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByText('4.0000 × 8.0000 µm/px (≈ 1.7× objective, from the slide file)')).toBeVisible();

  // A ruler drawn straight down the slide reads its length at the y resolution.
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const cx = box.x + box.width / 2;
  const top = box.y + box.height / 2 - 120;
  const bottom = box.y + box.height / 2 + 120;
  const a = await probeAt(page, cx, top);
  const b = await probeAt(page, cx, bottom);
  console.log('PROBE', JSON.stringify({ a, b, cx, top, bottom }));
  const rows = b[1] - a[1];
  expect(rows).toBeGreaterThan(50);
  expect(b[0] - a[0]).toBe(0);
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.mouse.move(cx, top);
  await page.mouse.down();
  await page.mouse.move(cx, bottom, { steps: 10 });
  await page.mouse.up();
  const ruler = page.getByRole('status', { name: 'Distance measurement' });
  await expect(ruler).toBeVisible();
  const microns = micronsOf(await ruler.innerText());
  // The probe gives whole pixels: within one pixel at each end. With the x value it would read half.
  expect(Math.abs(microns - rows * sidecar.mpp.y)).toBeLessThanOrEqual(2 * sidecar.mpp.y);
  await page.getByRole('button', { name: 'Pan', exact: true }).click();

  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await expect(panel(page).getByTestId('pathology-mpp')).toContainText(
    'Scan resolution 4.0000 × 8.0000 µm/px, from the slide file. The pixels are not square.'
  );
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Result JSON/ }).click();
  const json = JSON.parse(readFileSync((await (await download).path())!).toString('utf8'));
  expect(json.slide.mpp).toEqual({ ...sidecar.mpp, source: 'file' });
  expect(json.result.slideMpp).toEqual(sidecar.mpp);
  // 384 px × 4 µm across and 256 px × 8 µm down, at the model's 4 µm/px.
  expect(json.result.mpp).toBe(4);
  expect([json.result.width, json.result.height]).toEqual([
    (sidecar.width * sidecar.mpp.x) / 4,
    (sidecar.height * sidecar.mpp.y) / 4,
  ]);
  // Real tissue: the model finds some, not all.
  const counts = json.result.labelCounts as Record<string, number>;
  const tissue = (counts['1'] ?? 0) / (json.result.width * json.result.height);
  expect(tissue).toBeGreaterThan(0.2);
  expect(tissue).toBeLessThan(0.95);
  expect(errors).toEqual([]);
});
