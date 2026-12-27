import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { TEST_PROFILE_DESCRIPTION, wideGamutTestProfile } from './fixtures/icc';
import { realJpegTiledSlide } from './fixtures/real-jpeg-slide';

// The slide's colour profile and brightness, contrast and gamma (#286) are
// for display only. On the example section (CPTAC-COAD, CC BY 4.0) as JPEG
// tiles with an embedded profile: the view changes, while the model's
// result and every data export stay byte for byte the same. With the real
// Aperio AT2 slide in E2E_WSI_DIR, its scanner profile is read and applied.

test.use({ serviceWorkers: 'block' });

const EXAMPLES = join(process.cwd(), 'examples/pathology');

async function openPathology(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  return errors;
}

async function openSlideFile(page: Page, file: string | { name: string; buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).first().click();
  const c = await chooser;
  await (typeof file === 'string' ? c.setFiles(file) : c.setFiles({ ...file, mimeType: 'application/octet-stream' }));
}

async function step(page: Page, name: 'Open' | 'Run' | 'Segment' | 'Export') {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name }).click();
}

/** Wait until the view is complete: after a display change the tiles are
 *  read again (after a short pause while a slider moves), then drawn. */
async function settled(page: Page) {
  const viewer = page.getByTestId('pathology-viewer');
  await page.waitForTimeout(300);
  await expect
    .poll(async () => `${await viewer.getAttribute('data-tiles-reading')} ${await viewer.getAttribute('data-view-loaded')}`, {
      timeout: 60_000,
    })
    .toBe('0 true');
  await page.waitForTimeout(300);
}

/** Mean RGB of the slide view, from a screenshot of it. */
async function viewMean(page: Page): Promise<[number, number, number]> {
  const png = await page.getByTestId('pathology-viewer').screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const s = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < d.length; i += 4 * 13) {
      s[0] += d[i]!;
      s[1] += d[i + 1]!;
      s[2] += d[i + 2]!;
      n++;
    }
    return [s[0]! / n, s[1]! / n, s[2]! / n] as [number, number, number];
  }, png.toString('base64'));
}

/** Move a slider as a user would: React listens for the input event. */
async function setSlider(slider: Locator, value: string) {
  await slider.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function download(page: Page, button: RegExp): Promise<Buffer> {
  const done = page.waitForEvent('download');
  await page.getByRole('button', { name: button }).click();
  const d: Download = await done;
  return readFileSync(await d.path());
}

/** The Result JSON without the fields that change with every export or run. */
function stable(json: Buffer): unknown {
  const v = JSON.parse(json.toString('utf8'));
  const drop = (o: unknown) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (['createdAt', 'durationMs', 'files'].includes(k)) delete (o as Record<string, unknown>)[k];
      else drop((o as Record<string, unknown>)[k]);
    }
  };
  drop(v);
  return v;
}

async function runAndExport(page: Page) {
  await step(page, 'Run');
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  const labels = await download(page, /Label mask PNG/);
  const overlay = await download(page, /Overlay PNG/);
  const json = await download(page, /Result JSON/);
  return { labels, overlay, json: stable(json) };
}

test("display settings change the view only: the model's result and the exports stay byte for byte the same", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await openPathology(page);
  const svs = await realJpegTiledSlide({ iccProfile: wideGamutTestProfile() });
  await openSlideFile(page, { name: 'example-with-profile.svs', buffer: Buffer.from(svs) });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('example-with-profile.svs');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByTestId('slide-colour-profile')).toHaveText(
    `Colour profile: present (${TEST_PROFILE_DESCRIPTION}), not applied`
  );
  await step(page, 'Run');
  await page.getByTestId('pathology-run-picker').getByTestId('run-add-model').click();
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  await sheet.getByTestId('model-files').setInputFiles(
    ['tissue_mask.onnx', 'tissue_mask.json'].map((name) => ({
      name,
      buffer: readFileSync(join(EXAMPLES, name)),
      mimeType: 'application/octet-stream',
    }))
  );
  await expect(sheet.getByTestId('add-model-save')).toHaveText(/^(Add to Library|Add anyway)$/, { timeout: 30_000 });
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
  await settled(page);
  const storedView = await viewMean(page);

  // As stored: run and export.
  const before = await runAndExport(page);

  // Profile on, every slider moved.
  await step(page, 'Open');
  const display = page.getByRole('group', { name: 'Slide display' });
  await display.getByRole('switch', { name: /Apply the slide's colour profile/ }).check();
  for (const [label, value] of [
    ['Brightness', '0.12'],
    ['Contrast', '1.3'],
    ['Gamma', '0.8'],
  ] as const) {
    await setSlider(display.getByLabel(label), value);
  }
  await expect(display.getByTestId('display-adjusted')).toHaveText('Brightness +12 %, contrast 1.30, gamma 0.80');
  await expect(page.getByTestId('slide-colour-profile')).toContainText('applied');
  await expect(page.getByTestId('slide-colour-profile')).not.toContainText('not applied');
  await settled(page);
  const shownView = await viewMean(page);
  // The view did change.
  expect(Math.abs(shownView[1] - storedView[1]) + Math.abs(shownView[0] - storedView[0])).toBeGreaterThan(8);

  const after = await runAndExport(page);
  expect(after.labels.equals(before.labels), 'label mask PNG').toBe(true);
  expect(after.overlay.equals(before.overlay), 'overlay PNG').toBe(true);
  expect(after.json).toEqual(before.json);

  // The figure says how it was shown: a caption band under the image.
  const figure = await download(page, /Current view PNG/);
  const caption = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const corner = ctx.getImageData(1, bmp.height - 2, 1, 1).data;
    return { height: bmp.height, corner: [...corner.subarray(0, 3)] };
  }, figure.toString('base64'));
  expect(caption.corner).toEqual([0x0b, 0x12, 0x20]);

  // Reset puts brightness, contrast and gamma back; the summary goes.
  await step(page, 'Open');
  await display.getByRole('button', { name: 'Reset' }).click();
  await expect(display.getByTestId('display-adjusted')).toHaveCount(0);
  await expect(display.getByLabel('Gamma')).toHaveValue('1');
  expect(errors).toEqual([]);
});

test('a slide without a colour profile: the switch is off and says so; the sliders still work', async ({ page }) => {
  const errors = await openPathology(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByRole('complementary', { name: 'Details' })).toContainText('Pyramid levels');
  const display = page.getByRole('group', { name: 'Slide display' });
  await expect(display.getByRole('switch', { name: /Apply the slide's colour profile/ })).toBeDisabled();
  await expect(display.getByTestId('colour-profile-note')).toHaveText('This file has no colour profile.');
  await expect(page.getByTestId('slide-colour-profile')).toHaveCount(0);
  await settled(page);
  const before = await viewMean(page);
  await setSlider(display.getByLabel('Brightness'), '0.2');
  await expect(display.getByTestId('display-adjusted')).toHaveText('Brightness +20 %');
  await settled(page);
  await expect.poll(async () => (await viewMean(page))[0]).toBeGreaterThan(before[0] + 10);
  expect(errors).toEqual([]);
});

// The real Aperio AT2 slide of the viewer review (Zenodo 14225659, CC BY 4.0),
// with its 1.69 MB scanner profile. Put 340DD_HE.svs in E2E_WSI_DIR to run.
test.describe('real Aperio AT2 slide', () => {
  const dir = process.env.E2E_WSI_DIR ?? '';
  const file = '340DD_HE.svs';
  test.skip(!dir || !existsSync(join(dir, file)), `put ${file} in E2E_WSI_DIR to run`);

  test("the scanner's profile is read and, when switched on, applied in the view", async ({ page }) => {
    test.setTimeout(240_000);
    const errors = await openPathology(page);
    await openSlideFile(page, join(dir, file));
    await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('93,624', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Show details' }).click();
    await expect(page.getByTestId('slide-colour-profile')).toHaveText(/^Colour profile: present \(AT2.*\), not applied$/);
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
    await settled(page);
    const viewer = page.getByTestId('pathology-viewer');
    const stored = (await viewer.screenshot()).toString('base64');
    await page.getByRole('group', { name: 'Slide display' }).getByRole('switch').check();
    await expect(page.getByTestId('slide-colour-profile')).toHaveText(/, applied$/);
    await settled(page);
    const shown = (await viewer.screenshot()).toString('base64');
    // Pixel by pixel over the tissue (darker than glass): the stored colours
    // are much darker than the profile intends (review X1).
    const tissue = await page.evaluate(async ([a, b]) => {
      const pixels = async (b64: string) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      };
      const [p, q] = [await pixels(a!), await pixels(b!)];
      let n = 0;
      let lift = 0;
      for (let i = 0; i < p.length; i += 4) {
        // Tissue: darker than glass, lighter than the black around the slide.
        const sum = p[i]! + p[i + 1]! + p[i + 2]!;
        if (sum > 540 || sum < 90) continue;
        n++;
        lift += q[i]! + q[i + 1]! + q[i + 2]! - (p[i]! + p[i + 1]! + p[i + 2]!);
      }
      return { share: n / (p.length / 4), lift: n ? lift / n / 3 : 0 };
    }, [stored, shown]);
    console.log(JSON.stringify(tissue));
    expect(tissue.share).toBeGreaterThan(0.02);
    expect(tissue.lift).toBeGreaterThan(15);
    expect(errors).toEqual([]);
  });
});
