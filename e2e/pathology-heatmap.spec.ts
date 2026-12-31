import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';

/**
 * Heatmaps (#287, PV5) on the real example H&E section (CPTAC-COAD, IDC,
 * CC BY 4.0). The heatmap is the example tissue model's own output read as a
 * score: the same ONNX file (examples/pathology/tissue_mask.onnx) with a
 * manifest that says "heatmap" and softmax, so each pixel's score is the
 * model's tissue probability. No other model or weights are used.
 *
 * Checked: the colour bar names the score; the overlay is in the colour map
 * (the lower, blue half on the glass, green to yellow on tissue); the cursor
 * readout gives the score, high on the section and low on the glass; the
 * threshold hides low scores on screen; and the score map PNG is the same
 * bytes before and after the threshold moved.
 *
 * PV_SHOTS=<dir> also saves the viewer in the light and the dark theme.
 */

test.use({ serviceWorkers: 'block' });

const EXAMPLES = 'examples/pathology';

function heatmapManifest(): Buffer {
  const m = JSON.parse(readFileSync(join(EXAMPLES, 'tissue_mask.json'), 'utf8'));
  return Buffer.from(
    JSON.stringify({ ...m, name: 'Tissue score (example model as a heatmap)', activation: 'softmax', output: { type: 'heatmap', label: 'tissue' } }),
  );
}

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

async function runHeatmap(page: Page): Promise<void> {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByTestId('pathology-run-picker').getByTestId('run-add-model').click();
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  await sheet.getByTestId('model-files').setInputFiles([
    { name: 'tissue_score.onnx', mimeType: 'application/octet-stream', buffer: readFileSync(join(EXAMPLES, 'tissue_mask.onnx')) },
    { name: 'tissue_score.json', mimeType: 'application/octet-stream', buffer: heatmapManifest() },
  ]);
  const save = sheet.getByTestId('add-model-save');
  await expect(save).toHaveText(/^(Add to Library|Add anyway)$/, { timeout: 30_000 });
  await save.click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue score');
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(page.getByTestId('heatmap-colour-bar')).toBeVisible({ timeout: 60_000 });
}

/** Overlay pixels: how many are painted, and how many are in the map's lower half (purple to blue) and near its top (green to yellow). */
async function overlayColours(page: Page): Promise<{ n: number; low: number; high: number }> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]')!;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    let low = 0;
    let high = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! === 0) continue;
      n++;
      // Un-premultiplied colour. The map's lower half (purple to blue-teal) has more blue than green
      // and red; its top (green to yellow) has far more green than blue.
      if (d[i + 2]! > d[i + 1]! + 10 && d[i + 2]! > d[i]!) low++;
      if (d[i + 1]! > 150 && d[i + 1]! > d[i + 2]! + 60) high++;
    }
    return { n, low, high };
  });
}

async function scoreAtScreen(page: Page, x: number, y: number): Promise<number> {
  await page.mouse.move(x, y);
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  const text = await page.getByRole('status', { name: 'Cursor position' }).innerText();
  const m = /Score (\d\.\d\d)/.exec(text);
  if (!m) throw new Error(`no score in "${text}"`);
  return Number(m[1]);
}

async function download(page: Page, name: RegExp): Promise<Buffer> {
  const d: Promise<Download> = page.waitForEvent('download');
  await page.getByRole('button', { name }).click();
  return readFileSync(await (await d).path());
}

test('heatmap: colour map, colour bar, score under the cursor, display-only threshold', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openExample(page, 'dark');
  await runHeatmap(page);
  const bar = page.getByTestId('heatmap-colour-bar');
  await expect(bar).toContainText('Score: tissue');
  await expect(bar).toContainText('0 to 1');

  // The colour map: purple over the glass, the top end over the section.
  await expect.poll(async () => (await overlayColours(page)).n).toBeGreaterThan(10_000);
  const all = await overlayColours(page);
  expect(all.low).toBeGreaterThan(1000);
  expect(all.high).toBeGreaterThan(1000);

  // The score under the cursor: high in the section's middle, low on the glass at its top left.
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  expect(await scoreAtScreen(page, cx + 80, cy)).toBeGreaterThan(0.5);
  // The glass point is 80 px in, clear of the mark tools bar down the viewer's left edge (#287 PV3).
  expect(await scoreAtScreen(page, box.x + 80, cy - 150)).toBeLessThan(0.5);

  // The score map as saved, before the threshold moves.
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Export' }).click();
  const before = await download(page, /Score map PNG/);

  // Threshold 0.5: the low scores go from the screen; the high ones stay.
  await bar.getByLabel('Show scores from').fill('0.5');
  await expect(bar.getByLabel('Show scores from')).toHaveAttribute('aria-valuetext', '0.50');
  await expect.poll(async () => (await overlayColours(page)).low).toBe(0);
  const shown = await overlayColours(page);
  expect(shown.high).toBeGreaterThan(all.high * 0.9);
  expect(shown.n).toBeLessThan(all.n * 0.8);
  // The readout still gives the score where it is hidden.
  expect(await scoreAtScreen(page, box.x + 80, cy - 150)).toBeLessThan(0.5);

  // Display only: the score map is the same bytes.
  const after = await download(page, /Score map PNG/);
  expect(after.equals(before)).toBe(true);

  if (process.env.PV_SHOTS) await shots(page, 'dark');
  expect(errors).toEqual([]);
});

async function shots(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const dir = process.env.PV_SHOTS!;
  mkdirSync(dir, { recursive: true });
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2);
  writeFileSync(join(dir, `pv5-heatmap-${theme}.png`), await page.screenshot({ type: 'png' }));
}

test('heatmap in the light theme', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await openExample(page, 'light');
  await runHeatmap(page);
  await expect.poll(async () => (await overlayColours(page)).n).toBeGreaterThan(10_000);
  await shots(page, 'light');
});
