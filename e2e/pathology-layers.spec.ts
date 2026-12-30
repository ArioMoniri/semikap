import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';

/**
 * The layer panel (#287, PV2) on the real example H&E section (CPTAC-COAD,
 * IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px) with G1's reference GeoJSON on
 * it (tests/fixtures/geometry/geojson-colon.geojson).
 *
 * - The reference is drawn as a double line: across its outline the vector
 *   canvas reads colour, a clear gap, colour.
 * - Every layer has show or hide and an opacity: the reference at 50 % is
 *   drawn at half alpha; the model result opens at 55 % (the value it was
 *   fixed at) and goes to 100 % and to hidden; the reviewer's brush shows in
 *   the key once painted and hides from there.
 * - Brush labels go by name: label 1 renamed "Tumour" is the name in the
 *   brush mask's sidecar.
 *
 * PV_SHOTS=<dir> also saves the panel and the slide in the light and the
 * dark theme.
 */

test.use({ serviceWorkers: 'block' });

const REFERENCE_RGB = [0xf0, 0xe4, 0x42] as const;
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const legend = (page: Page) => page.getByTestId('pathology-overlay-legend');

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
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('µm/px');
  return errors;
}

async function openReference(page: Page): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open reference' }).click();
  await (await chooser).setFiles({ name: 'reference.geojson', mimeType: 'application/geo+json', buffer: readFileSync('tests/fixtures/geometry/geojson-colon.geojson') });
  await expect(legend(page).getByRole('checkbox', { name: 'Reference' })).toBeVisible();
  await expect(legend(page)).not.toContainText('reading');
}

/** The view has come to rest and every layer is drawn for it. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
}

/** Reference-coloured pixels on the vector canvas, their largest alpha, and the columns that cross a double line. */
async function referenceInk(page: Page): Promise<{ n: number; maxAlpha: number; doubled: number }> {
  return page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return { n: 0, maxAlpha: 0, doubled: 0 };
    const { width: w, height: h } = c;
    const d = c.getContext('2d')!.getImageData(0, 0, w, h).data;
    // Colour is compared un-premultiplied, so a half-transparent line still reads as the reference.
    const isRef = (i: number) => d[i + 3]! > 20 && Math.hypot(d[i]! - rgb[0], d[i + 1]! - rgb[1], d[i + 2]! - rgb[2]) <= 40;
    let n = 0;
    let maxAlpha = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (!isRef(i)) continue;
      n++;
      maxAlpha = Math.max(maxAlpha, d[i + 3]!);
    }
    // Down each column: a run of reference colour, then 1 to 8 px with no ink at all, then reference colour again.
    let doubled = 0;
    for (let x = 0; x < w; x += 2) {
      let state = 0;
      let gap = 0;
      for (let y = 0; y < h; y++) {
        const i = (y * w + x) * 4;
        const ref = isRef(i);
        const clear = d[i + 3]! === 0;
        if (state === 0 && ref) state = 1;
        else if (state === 1 && !ref) {
          state = clear ? 2 : 0;
          gap = 1;
        } else if (state === 2) {
          if (ref && gap <= 8) {
            doubled++;
            break;
          }
          if (clear) gap++;
          else state = 0;
        }
      }
    }
    return { n, maxAlpha, doubled };
  }, REFERENCE_RGB);
}

/** The largest alpha on the mask and brush canvas, and how many pixels have any. */
async function overlayAlpha(page: Page): Promise<{ n: number; max: number }> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return { n: 0, max: 0 };
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    let max = 0;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i]! === 0) continue;
      n++;
      max = Math.max(max, d[i]!);
    }
    return { n, max };
  });
}

async function saveDownloads(page: Page, click: () => Promise<void>, count: number): Promise<Download[]> {
  const got: Download[] = [];
  const done = new Promise<void>((resolve) => {
    const on = (d: Download) => {
      got.push(d);
      if (got.length === count) {
        page.off('download', on);
        resolve();
      }
    };
    page.on('download', on);
  });
  await click();
  await done;
  return got;
}

test('layers: a double reference line, opacity and hiding for every layer, brush labels by name', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openExample(page);
  await openReference(page);
  await settled(page);

  // The reference: a double line, fully opaque to start.
  await expect.poll(async () => (await referenceInk(page)).doubled).toBeGreaterThan(40);
  const full = await referenceInk(page);
  expect(full.maxAlpha).toBeGreaterThan(240);

  // 50 %: the same lines at half alpha; the bitmap is only blitted again, so nothing is drawn anew.
  const refOpacity = panel(page).getByRole('slider', { name: 'Reference opacity' });
  await expect(refOpacity).toHaveAttribute('aria-valuetext', '100 %');
  await refOpacity.fill('50');
  await expect(refOpacity).toHaveAttribute('aria-valuetext', '50 %');
  await expect.poll(async () => (await referenceInk(page)).maxAlpha).toBeLessThan(140);
  const half = await referenceInk(page);
  expect(half.maxAlpha).toBeGreaterThan(115);
  expect(half.n / full.n).toBeGreaterThan(0.9);
  await settled(page);

  // Hidden from the panel, shown again from the key on the slide.
  await panel(page).getByRole('checkbox', { name: 'Show Reference' }).uncheck();
  await expect.poll(async () => (await referenceInk(page)).n).toBe(0);
  await expect(legend(page).getByRole('checkbox', { name: 'Reference' })).not.toBeChecked();
  await legend(page).getByRole('checkbox', { name: 'Reference' }).check();
  await expect.poll(async () => (await referenceInk(page)).maxAlpha).toBeGreaterThan(115);
  expect((await referenceInk(page)).maxAlpha).toBeLessThan(140);

  // Before a run, Reviewer and the model result say they have nothing yet, and are not in the key.
  const others = panel(page).getByRole('list', { name: 'Other layers' });
  await expect(others.getByTestId('raster-layer')).toHaveText([/Model result.*No result yet/, /Reviewer.*Nothing painted yet/, /SAM.*No mask yet/]);
  await expect(legend(page).getByRole('listitem')).toHaveText(['Reference']);

  // The model result opens at 55 %: the tissue mask is drawn at alpha 200 × 0.55.
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect.poll(async () => (await overlayAlpha(page)).n, { timeout: 60_000 }).toBeGreaterThan(1000);
  await expect.poll(async () => (await overlayAlpha(page)).max).toBeLessThanOrEqual(112);
  expect((await overlayAlpha(page)).max).toBeGreaterThanOrEqual(108);
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  const modelOpacity = panel(page).getByRole('slider', { name: 'Model result opacity' });
  await expect(modelOpacity).toHaveAttribute('aria-valuetext', '55 %');
  await modelOpacity.fill('100');
  await expect.poll(async () => (await overlayAlpha(page)).max).toBeGreaterThanOrEqual(198);
  await expect(legend(page).getByRole('listitem')).toHaveText(['Reference', 'Model result']);
  await legend(page).getByRole('checkbox', { name: 'Model result' }).uncheck();
  await expect.poll(async () => (await overlayAlpha(page)).n).toBe(0);
  await expect(panel(page).getByRole('checkbox', { name: 'Show Model result' })).not.toBeChecked();

  // The brush: label 1 renamed, painted, then in the key as Reviewer.
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.getByRole('button', { name: 'Brush', exact: true }).click();
  const settings = page.getByRole('group', { name: 'Brush settings' });
  await expect(settings.getByRole('button', { name: 'Label 1' })).toHaveAttribute('aria-pressed', 'true');
  await settings.getByRole('textbox', { name: 'Name of this label' }).fill('Tumour');
  await expect(settings.getByRole('button', { name: 'Tumour' })).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(cx - 60, cy + 60);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 60, { steps: 8 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  await expect(legend(page).getByRole('listitem')).toHaveText(['Reference', 'Model result', 'Reviewer']);
  await expect.poll(async () => (await overlayAlpha(page)).n).toBeGreaterThan(100);
  // At 0.7, as before: alpha 220 × 0.7.
  expect((await overlayAlpha(page)).max).toBeLessThanOrEqual(156);
  await legend(page).getByRole('checkbox', { name: 'Reviewer' }).uncheck();
  await expect.poll(async () => (await overlayAlpha(page)).n).toBe(0);
  await legend(page).getByRole('checkbox', { name: 'Reviewer' }).check();
  await expect.poll(async () => (await overlayAlpha(page)).n).toBeGreaterThan(100);

  if (process.env.PV_SHOTS) await shots(page, 'dark');

  // Hiding is display only: the brush mask is saved whole, its label by name.
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Export' }).click();
  const files = await saveDownloads(page, () => page.getByRole('button', { name: /Brush mask and measurement/ }).click(), 2);
  const json = files.find((d) => d.suggestedFilename().endsWith('.json'))!;
  const sidecar = JSON.parse(readFileSync(await json.path(), 'utf8'));
  expect(sidecar.mask.values['1']).toBe('Tumour (label 1, #ef4444)');
  expect(sidecar.mask.values['2']).toBe('Label 2 (label 2, #22c55e)');
  expect(JSON.stringify(sidecar.mask.values)).not.toMatch(/\bred\b/);
  expect(errors).toEqual([]);
});

async function shots(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const dir = process.env.PV_SHOTS!;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(5, 5);
  writeFileSync(join(dir, `pv2-layers-${theme}.png`), await page.screenshot({ type: 'png' }));
  writeFileSync(join(dir, `pv2-panel-${theme}.png`), await panel(page).screenshot({ type: 'png' }));
}

test('layers in the light theme: the panel and the key', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await openExample(page, 'light');
  await openReference(page);
  await panel(page).getByRole('slider', { name: 'Reference opacity' }).fill('60');
  await page.getByRole('button', { name: 'Brush', exact: true }).click();
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await shots(page, 'light');
});
