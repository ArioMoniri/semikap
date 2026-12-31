import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Scale and figures (#287, PV4) on the real example H&E section
 * (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px from its sidecar).
 *
 * - The scale bar's µm per screen pixel agrees with the cursor readout: two
 *   points 200 px apart on screen read slide pixels whose distance × 4 µm is
 *   200 × that value, within 1 %; the bar is as long on screen as it says.
 * - A zoom preset (2 µm per screen pixel) goes there; "Slide pixels" (the
 *   old "1:1") is 4 µm, the slide's own pixel; a turn keeps the zoom.
 * - The view PNG has a scale bar in its band: its white bar, measured in the
 *   file, is a round length (1, 2 or 5 × 10ⁿ µm) at the zoom shown; the key
 *   names the reference; the caption row is still last.
 *
 * PV_SHOTS=<dir> also saves the viewer and the figure in light and dark.
 */

test.use({ serviceWorkers: 'block' });

const MPP = 4;
const scale = (page: Page) => page.getByTestId('scale-bar');
const zoom = (page: Page) => page.getByRole('combobox', { name: 'Zoom, µm per screen pixel' });

async function openExample(page: Page, theme: 'light' | 'dark'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((t) => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    localStorage.setItem('tamias-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
  return errors;
}

const settled = (page: Page) => expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });

async function readout(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

/** µm per screen pixel from the cursor readout: two points 200 px apart across the viewer's middle. */
async function measured(page: Page): Promise<number> {
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const a = await readout(page, cx - 100, cy);
  const b = await readout(page, cx + 100, cy);
  return (Math.hypot(b[0] - a[0], b[1] - a[1]) * MPP) / 200;
}

const shown = async (page: Page) => Number(await scale(page).getAttribute('data-um-per-px'));

test('scale bar and zoom in µm per screen pixel agree with the cursor readout; the view PNG has the scale bar', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openExample(page, 'dark');
  await settled(page);

  // Fitted: the bar's value is the readout's.
  const fit = await shown(page);
  expect(Math.abs((await measured(page)) - fit) / fit).toBeLessThan(0.01);
  // The bar is as long on screen as it says: its µm over the µm per pixel.
  const bar = scale(page).getByRole('img', { name: /^Scale bar, / });
  const um = Number(await scale(page).getAttribute('data-um'));
  const width = (await bar.locator('span').first().boundingBox())!.width;
  expect(Math.abs(width - um / fit)).toBeLessThanOrEqual(1);
  await expect(bar).toHaveAccessibleName(new RegExp(`^Scale bar, (${um} µm|${um / 1000} mm)$`));

  // A preset: 2 µm per screen pixel, then checked by the readout.
  await expect(zoom(page).locator('option')).toHaveText(['', '16 µm', '8 µm', '4 µm', '2 µm', '1 µm', '0.5 µm'].map((t, i) => (i === 0 ? /µm/ : t)));
  await zoom(page).selectOption('2');
  await settled(page);
  await expect.poll(() => shown(page)).toBeCloseTo(2, 2);
  expect(Math.abs((await measured(page)) - 2) / 2).toBeLessThan(0.01);
  await expect(zoom(page)).toHaveValue('2');

  // Turned, the same zoom.
  await page.getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press(']');
  await settled(page);
  expect(await shown(page)).toBeCloseTo(2, 2);
  expect(Math.abs((await measured(page)) - 2) / 2).toBeLessThan(0.01);
  await page.keyboard.press('[');
  await settled(page);

  // "Slide pixels": one slide pixel per screen pixel, 4 µm here.
  await page.getByRole('button', { name: 'Slide pixels' }).click();
  await settled(page);
  await expect.poll(() => shown(page)).toBeCloseTo(MPP, 2);
  await expect(zoom(page)).toHaveValue('4');

  // A reference for the key, then the figure, fitted again.
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('complementary', { name: 'Pathology panel' }).getByRole('button', { name: 'Open reference' }).click();
  await (await chooser).setFiles({ name: 'reference.geojson', mimeType: 'application/geo+json', buffer: readFileSync('tests/fixtures/geometry/geojson-colon.geojson') });
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect.poll(() => shown(page)).toBeCloseTo(fit, 2);
  await settled(page);
  const u = await shown(page);
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Export' }).click();
  await page.mouse.move(5, 5);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Current view PNG/ }).click();
  const png = readFileSync(await (await download).path());
  const view = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="pathology-viewer"] [role="img"][aria-label="Slide"]')!.getBoundingClientRect();
    return { w: Math.round(r.width * devicePixelRatio), h: Math.round(r.height * devicePixelRatio) };
  });
  expect(png.readUInt32BE(16)).toBe(view.w);
  // The scale bar and key row, then the caption row, 28 px each.
  expect(png.readUInt32BE(20)).toBe(view.h + 56);
  const band = await page.evaluate(
    async ({ b64, top }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      // The longest run of pure white in the first band row: the bar.
      let longest = 0;
      for (let y = top; y < top + 28; y++) {
        const d = ctx.getImageData(0, y, c.width, 1).data;
        let run = 0;
        for (let x = 0; x < c.width; x++) {
          const white = d[x * 4]! === 255 && d[x * 4 + 1]! === 255 && d[x * 4 + 2]! === 255;
          run = white ? run + 1 : 0;
          longest = Math.max(longest, run);
        }
      }
      // Reference yellow in the key.
      const row = ctx.getImageData(0, top, c.width, 28).data;
      let yellow = 0;
      for (let i = 0; i < row.length; i += 4) if (Math.hypot(row[i]! - 0xf0, row[i + 1]! - 0xe4, row[i + 2]! - 0x42) < 40) yellow++;
      const corner = [...ctx.getImageData(1, c.height - 2, 1, 1).data.subarray(0, 3)];
      return { longest, yellow, corner };
    },
    { b64: png.toString('base64'), top: view.h },
  );
  // A round length at the zoom shown (DPR 1: one figure pixel is one screen pixel).
  const lengthUm = band.longest * u;
  const round = [1, 2, 5].flatMap((s) => [1, 10, 100, 1000, 10000].map((p) => s * p)).reduce((best, r) => (Math.abs(r - lengthUm) < Math.abs(best - lengthUm) ? r : best));
  expect(Math.abs(band.longest - round / u), `bar ${band.longest} px at ${u} µm/px`).toBeLessThanOrEqual(1);
  expect(band.longest).toBeLessThanOrEqual(200);
  expect(band.longest).toBeGreaterThan(80);
  expect(band.yellow).toBeGreaterThan(20);
  expect(band.corner).toEqual([0x0b, 0x12, 0x20]);

  if (process.env.PV_SHOTS) await shots(page, 'dark', png);
  expect(errors).toEqual([]);
});

async function shots(page: Page, theme: 'light' | 'dark', figure?: Buffer): Promise<void> {
  const dir = process.env.PV_SHOTS!;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `pv4-viewer-${theme}.png`), await page.screenshot({ type: 'png' }));
  if (figure) writeFileSync(join(dir, `pv4-figure-${theme}.png`), figure);
}

test('scale bar in the light theme', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await openExample(page, 'light');
  await settled(page);
  await page.mouse.move(5, 5);
  await shots(page, 'light');
});
