import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The compare view (#287 PV6) on the real example H&E section (CPTAC-COAD,
 * IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px).
 *
 * - This slide twice: the second pane opens at the same place; zoom, pan and
 *   a turn in the first pane move the second (the cursor readout at both
 *   panes' centres gives the same slide pixel), and a drag in the second
 *   moves the first. With "Move together" off the second stays put; on
 *   again, the two keep the offset they had.
 * - Layer sets: the reference outline is in the first pane; the second shows
 *   it only when it is ticked there.
 * - Another slide: tests/fixtures/pathology/colon_aniso_4x8.tif, a crop of
 *   the same section (x from 1024, y from 256) stored at 4 × 8 µm/px. The
 *   panes are linked in µm: with the first pane at slide pixel (x, y) near
 *   the crop's corner, the second is at (x, y / 2).
 *
 * PV_SHOTS=<dir> also saves the panes in the light and the dark theme.
 */

test.use({ serviceWorkers: 'block' });

type Pt = [number, number];
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const paneB = (page: Page) => page.getByTestId('compare-pane');
const REFERENCE_RGB = [0xf0, 0xe4, 0x42] as const;

async function openExample(page: Page, theme: 'light' | 'dark' = 'dark') {
  await page.addInitScript((t) => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    localStorage.setItem('tamias-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
}

const centre = async (l: Locator): Promise<Pt> => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};

/** The slide pixel under a page point, from the pane's own cursor readout. */
async function readA(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(...p);
  const s = page.getByRole('status', { name: 'Cursor position' });
  await expect(s).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await s.innerText())!;
  return [Number(m[1]), Number(m[2])];
}
async function readB(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(...p);
  const s = page.getByRole('status', { name: 'Second pane cursor' });
  await expect(s).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await s.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

/** Both panes' centre readouts, once the views have come to rest. */
async function centres(page: Page): Promise<{ a: Pt; b: Pt }> {
  await page.waitForTimeout(600);
  return { a: await readA(page, await centre(page.getByTestId('pathology-viewer'))), b: await readB(page, await centre(page.getByTestId('compare-viewer'))) };
}

async function drag(page: Page, from: Pt, by: Pt) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 8 });
  await page.mouse.up();
}

const near = (p: Pt, q: Pt, tol = 3) => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol;

async function ink(page: Page, scope: 'first-pane' | 'compare-viewer', rgb: readonly number[]): Promise<number> {
  return page.evaluate(
    ([scope, rgb]) => {
      const c = document.querySelector<HTMLCanvasElement>(`[data-testid="${scope}"] [data-testid="pathology-vector-canvas"]`);
      if (!c || c.width === 0) return 0;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 20 && Math.hypot(d[i]! - rgb[0]!, d[i + 1]! - rgb[1]!, d[i + 2]! - rgb[2]!) <= 40) n++;
      return n;
    },
    [scope, rgb] as const,
  );
}

test('this slide twice: zoom, pan and turn move together, either pane leads; unsynced the second stays; synced again the offset stays; layer sets', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openExample(page);
  await panel(page).getByRole('button', { name: 'This slide twice' }).click();
  await expect(paneB(page)).toBeVisible();
  await expect(page.getByTestId('compare-meta')).toHaveText('2,560 × 1,024 px · 4.000 µm/px · linked in µm');
  let c = await centres(page);
  expect(near(c.a, c.b), `${c.a} ${c.b}`).toBe(true);

  // The first pane leads: zoom in and pan.
  for (let k = 0; k < 3; k++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await drag(page, await centre(page.getByTestId('pathology-viewer')), [-70, 40]);
  c = await centres(page);
  expect(near(c.a, c.b), `zoom and pan: ${c.a} ${c.b}`).toBe(true);
  // A turn: the second pane turns too.
  await page.getByRole('button', { name: 'Turn right' }).click();
  await expect(page.getByRole('status', { name: 'Second pane orientation' })).toHaveText('Turned 90° clockwise');
  c = await centres(page);
  expect(near(c.a, c.b), `turned: ${c.a} ${c.b}`).toBe(true);
  // The second pane leads: a drag there moves the first.
  await drag(page, await centre(page.getByTestId('compare-viewer')), [50, 30]);
  const led = await centres(page);
  expect(near(led.a, led.b), `second leads: ${led.a} ${led.b}`).toBe(true);
  expect(Math.hypot(led.a[0] - c.a[0], led.a[1] - c.a[1])).toBeGreaterThan(20);

  // Unsynced: the first moves alone.
  await paneB(page).getByRole('checkbox', { name: 'Move together' }).uncheck();
  await drag(page, await centre(page.getByTestId('pathology-viewer')), [60, 0]);
  const apart = await centres(page);
  expect(near(apart.b, led.b), 'the second pane stayed').toBe(true);
  expect(near(apart.a, led.a)).toBe(false);
  // Synced again: the offset stays as the first pane pans.
  await paneB(page).getByRole('checkbox', { name: 'Move together' }).check();
  const off: Pt = [apart.b[0] - apart.a[0], apart.b[1] - apart.a[1]];
  await drag(page, await centre(page.getByTestId('pathology-viewer')), [-40, 50]);
  const kept = await centres(page);
  expect(near([kept.b[0] - kept.a[0], kept.b[1] - kept.a[1]], off), `offset ${off} → ${[kept.b[0] - kept.a[0], kept.b[1] - kept.a[1]]}`).toBe(true);
  expect(near(kept.a, apart.a)).toBe(false);

  // Layer sets: the reference in the first pane, and in the second only when ticked there.
  await page.getByRole('button', { name: 'Reset' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open reference' }).click();
  await (await chooser).setFiles({ name: 'reference.geojson', mimeType: 'application/geo+json', buffer: readFileSync('tests/fixtures/geometry/geojson-colon.geojson') });
  await expect.poll(() => ink(page, 'first-pane', REFERENCE_RGB), { timeout: 20_000 }).toBeGreaterThan(100);
  await page.waitForTimeout(500);
  expect(await ink(page, 'compare-viewer', REFERENCE_RGB)).toBe(0);
  await paneB(page).getByRole('checkbox', { name: 'Show Reference in this pane' }).check();
  await expect.poll(() => ink(page, 'compare-viewer', REFERENCE_RGB), { timeout: 20_000 }).toBeGreaterThan(100);
  await paneB(page).getByRole('checkbox', { name: 'Show Reference in this pane' }).uncheck();
  await expect.poll(() => ink(page, 'compare-viewer', REFERENCE_RGB)).toBe(0);

  await paneB(page).getByRole('button', { name: 'Close the second pane' }).click();
  await expect(paneB(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('another slide at 4 × 8 µm/px: the panes are linked in µm', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openExample(page);
  // The first pane near slide pixel (192, 256): µm (768, 1024), inside the crop's extent.
  for (let k = 0; k < 4; k++) await page.getByRole('button', { name: 'Zoom in' }).click();
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const mid = await centre(page.getByTestId('pathology-viewer'));
  for (let k = 0; k < 3; k++) {
    await page.waitForTimeout(400);
    const at = await readA(page, mid);
    const probe = await readA(page, [mid[0] + 100, mid[1]]);
    const scale = 100 / (probe[0] - at[0]);
    const by: Pt = [(at[0] - 192) * scale, (at[1] - 256) * scale];
    if (Math.hypot(...by) < 3) break;
    await drag(page, [box.x + box.width / 2, box.y + box.height / 2], [Math.max(-box.width / 2 + 10, Math.min(box.width / 2 - 10, by[0])), Math.max(-box.height / 2 + 10, Math.min(box.height / 2 - 10, by[1]))]);
  }
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Another slide…' }).click();
  await (await chooser).setFiles('tests/fixtures/pathology/colon_aniso_4x8.tif');
  await expect(page.getByTestId('compare-meta')).toHaveText('384 × 256 px · 4.000 × 8.000 µm/px · linked in µm');
  let c = await centres(page);
  expect(near(c.b, [c.a[0], c.a[1] / 2]), `${c.a} ${c.b}`).toBe(true);
  // Pan and zoom the first: the second keeps x by 4 µm and y by 8 µm.
  await drag(page, mid, [30, -20]);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  c = await centres(page);
  expect(near(c.b, [c.a[0], c.a[1] / 2]), `${c.a} ${c.b}`).toBe(true);
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test(`compare in the ${theme} theme`, async ({ page }) => {
    test.skip(!process.env.PV_SHOTS, 'screenshots only');
    await openExample(page, theme);
    const chooser = page.waitForEvent('filechooser');
    await panel(page).getByRole('button', { name: 'Open reference' }).click();
    await (await chooser).setFiles({ name: 'reference.geojson', mimeType: 'application/geo+json', buffer: readFileSync('tests/fixtures/geometry/geojson-colon.geojson') });
    await panel(page).getByRole('button', { name: 'This slide twice' }).click();
    await expect(paneB(page)).toBeVisible();
    for (let k = 0; k < 2; k++) await page.getByRole('button', { name: 'Zoom in' }).click();
    await paneB(page).getByRole('checkbox', { name: 'Show Reference in this pane' }).check();
    await page.getByRole('button', { name: 'Turn right' }).click();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(1500);
    const dir = process.env.PV_SHOTS!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `pv6-compare-${theme}.png`), await page.screenshot({ type: 'png' }));
  });
}
