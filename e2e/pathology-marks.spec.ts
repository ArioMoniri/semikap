import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Vector tools on the Reviewer layer (#287 PV3), on the real example H&E
 * section (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px):
 *
 * - The point counter counts Counted, Negative and Excluded cells by key
 *   (C, N, X), each drawn by the viewer with its own marker.
 * - A rectangle dragged on a turned and mirrored slide measures the level-0
 *   box under it: its area is the product of the side lengths the cursor
 *   readout gives at its corners, in µm.
 * - A counting region of the NET preset measures 2.000 mm²; counted cells
 *   inside it are counted for it.
 * - Ctrl+Z and Ctrl+Shift+Z undo and redo.
 * - Saved GeoJSON is QuPath-style (Points by class, closed Polygons), and
 *   reading it back gives the same counts and areas.
 *
 * PV_SHOTS=<dir> also saves the marks in the light and the dark theme.
 */

test.use({ serviceWorkers: 'block' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Mark tools' });

async function openExample(page: Page, theme: 'light' | 'dark' = 'dark'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((t) => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    localStorage.setItem('tamias-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Segment' }).click();
  return errors;
}

async function settled(page: Page): Promise<void> {
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
}

/** The level-0 pixel the cursor readout gives at a page point. */
async function readout(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

/** White marker ink on the viewer's vector canvas (the Reviewer layer opens at 70 % opacity). */
async function whiteInk(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 120 && d[i]! > 240 && d[i + 1]! > 240 && d[i + 2]! > 240) n++;
    return n;
  });
}

const count = (page: Page, cls: string) => panel(page).locator(`[data-count="${cls}"]`);

test('count cells, draw on a turned slide, a 2 mm² region, undo, redo, GeoJSON out and in', async ({ page }) => {
  const errors = await openExample(page);
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const at = (fx: number, fy: number): [number, number] => [box.x + box.width * fx, box.y + box.height * fy];
  const slide = viewer(page).getByRole('img', { name: 'Slide' });

  // Counted, Negative and Excluded by key, on the focused slide.
  await slide.focus();
  await page.keyboard.press('c');
  await expect(bar(page).getByRole('button', { name: 'Count cells' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('toolbar', { name: 'Slide tools' }).getByRole('button', { name: 'Pan' })).toHaveAttribute('aria-pressed', 'false');
  const before = await whiteInk(page);
  for (const fx of [0.46, 0.5, 0.54]) await page.mouse.click(...at(fx, 0.5));
  await page.keyboard.press('n');
  await page.mouse.click(...at(0.5, 0.56));
  await page.keyboard.press('x');
  await page.mouse.click(...at(0.5, 0.62));
  await expect(count(page, 'counted')).toHaveText('3');
  await expect(count(page, 'negative')).toHaveText('1');
  await expect(count(page, 'excluded')).toHaveText('1');
  // The viewer draws them on its vector canvas.
  await expect.poll(() => whiteInk(page)).toBeGreaterThan(before + 40);

  // A rectangle on a slide turned 90° clockwise and mirrored.
  await page.keyboard.press(']');
  await page.keyboard.press('m');
  await expect(page.getByRole('status', { name: 'Slide orientation' })).toContainText('mirrored');
  await settled(page);
  const a = at(0.45, 0.4);
  const b = at(0.53, 0.6);
  const ra = await readout(page, ...a);
  const rb = await readout(page, ...b);
  // Both corners on the tissue section (2560 × 1024 px), so nothing is cut at the slide's edge.
  for (const r of [ra, rb]) expect(r[0] >= 0 && r[0] <= 2560 && r[1] >= 0 && r[1] <= 1024).toBe(true);
  await page.keyboard.press('q');
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b, { steps: 6 });
  await page.mouse.up();
  const row = panel(page).getByTestId('mark-row').filter({ hasText: 'Rectangle' });
  await expect(row).toHaveCount(1);
  const areaText = await row.getByTestId('mark-area').innerText();
  // "0.123 mm²" above 0.1 mm², else "1,234 µm²".
  const area = Number(areaText.replace(/[^\d.]/g, '')) * (areaText.includes('mm²') ? 1e6 : 1);
  // Side lengths in µm from the readout at its corners (whole pixels, so within a pixel a side).
  const w = Math.abs(rb[0] - ra[0]) * 4;
  const h = Math.abs(rb[1] - ra[1]) * 4;
  // Shown to 0.001 mm² (1,000 µm²); the readout is to a whole pixel (4 µm) at each corner.
  expect(Math.abs(area - w * h)).toBeLessThan(4 * (w + h) + 16 + 500);
  // On a turned view the screen's x runs along the slide's y.
  expect(Math.abs(rb[0] - ra[0])).toBeGreaterThan(0);

  // Back upright; a NET counting region round the counted cells.
  await page.getByRole('toolbar', { name: 'Slide tools' }).getByRole('button', { name: 'Reset' }).click();
  await settled(page);
  await bar(page).getByRole('button', { name: 'Counting region' }).click();
  await page.getByRole('combobox', { name: 'Region area' }).selectOption('net');
  await page.mouse.click(...at(0.5, 0.5));
  const region = panel(page).getByTestId('mark-row').filter({ hasText: 'Counting region' });
  await expect(region.getByTestId('mark-area')).toHaveText('2.000 mm²');
  await expect(region).toContainText('3 counted');
  // A coded note, from the list.
  await region.getByRole('combobox').selectOption({ label: 'Unsure' });

  // Undo the note and the region; redo them.
  await slide.focus();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(panel(page).getByTestId('mark-row')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+Shift+z');
  await expect(region).toHaveCount(1);
  await expect(region.getByRole('combobox')).toHaveValue('unsure');

  // Save as GeoJSON.
  const download = page.waitForEvent('download');
  await panel(page).getByRole('button', { name: 'Save GeoJSON' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/marks.*\.geojson$/);
  const text = readFileSync((await file.path())!, 'utf8');
  const fc = JSON.parse(text) as { type: string; features: { geometry: { type: string; coordinates: unknown }; properties: { classification?: { name: string } } }[] };
  expect(fc.type).toBe('FeatureCollection');
  expect(fc.features.filter((f) => f.geometry.type === 'Point').map((f) => f.properties.classification!.name).sort()).toEqual(['Counted', 'Counted', 'Counted', 'Excluded', 'Negative']);
  const polys = fc.features.filter((f) => f.geometry.type === 'Polygon');
  expect(polys).toHaveLength(2);
  for (const p of polys) {
    const ring = (p.geometry.coordinates as number[][][])[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  }
  expect(polys.map((p) => p.properties.classification?.name ?? null)).toContain('Unsure');

  // Clear, then read it back in.
  await panel(page).getByRole('button', { name: 'Clear marks' }).click();
  await expect(count(page, 'counted')).toHaveText('0');
  await panel(page).getByTestId('marks-import-input').setInputFiles({ name: 'marks.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(text) });
  await expect(panel(page).getByRole('status').filter({ hasText: '7 marks added.' })).toBeVisible();
  await expect(count(page, 'counted')).toHaveText('3');
  await expect(count(page, 'negative')).toHaveText('1');
  await expect(count(page, 'excluded')).toHaveText('1');
  // The region comes back as its outline, within 0.1 % of 2 mm².
  const back = panel(page).getByTestId('mark-row').filter({ hasText: 'Polygon' }).filter({ has: page.getByRole('combobox') });
  const areas = await back.getByTestId('mark-area').allInnerTexts();
  expect(areas.some((t) => /^(1\.99\d|2\.00\d) mm²$/.test(t))).toBe(true);
  expect(errors).toEqual([]);
});

async function shots(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const errors = await openExample(page, theme);
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const at = (fx: number, fy: number): [number, number] => [box.x + box.width * fx, box.y + box.height * fy];
  await viewer(page).getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press('c');
  for (const [fx, fy] of [[0.46, 0.48], [0.5, 0.5], [0.53, 0.47], [0.49, 0.55]] as const) await page.mouse.click(...at(fx, fy));
  await page.keyboard.press('n');
  await page.mouse.click(...at(0.55, 0.53));
  await page.keyboard.press('x');
  await page.mouse.click(...at(0.44, 0.53));
  await page.keyboard.press('e');
  await page.mouse.move(...at(0.62, 0.35));
  await page.mouse.down();
  await page.mouse.move(...at(0.74, 0.5), { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('g');
  await page.mouse.click(...at(0.5, 0.51));
  const dir = process.env.PV_SHOTS!;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(...at(0.3, 0.6));
  writeFileSync(join(dir, `pv3-region-tool-${theme}.png`), await page.screenshot({ type: 'png' }));
  await page.keyboard.press('Escape');
  await expect(bar(page).getByRole('button', { name: 'Counting region' })).toHaveAttribute('aria-pressed', 'false');
  await panel(page).getByTestId('mark-row').filter({ hasText: 'Counting region' }).getByRole('button', { name: 'Counting region', exact: true }).click();
  await page.mouse.move(box.x + 5, box.y + box.height - 5);
  await settled(page);
  writeFileSync(join(dir, `pv3-marks-${theme}.png`), await page.screenshot({ type: 'png' }));
  writeFileSync(join(dir, `pv3-panel-${theme}.png`), await panel(page).screenshot({ type: 'png' }));
  expect(errors).toEqual([]);
}

test('marks in the light theme', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await shots(page, 'light');
});

test('marks in the dark theme', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await shots(page, 'dark');
});
