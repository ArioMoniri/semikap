import { readFileSync } from 'node:fs';
import { expect, test, type Download, type Page } from '@playwright/test';

/**
 * A whole-slide run belongs to the slide it started on (issue #178). Opening
 * another slide while the run is going stops it: nothing from it is drawn on
 * the new slide, Export is not offered for it, and the Result JSON of a run
 * on the new slide carries the new slide's numbers only.
 *
 * Both slides are real tissue: the example H&E section (CPTAC-COAD, IDC,
 * CC BY 4.0, 2560 x 1024 px with a sidecar giving 4 µm/px), and a 512 x 512
 * PNG cut from its right half, which has no sidecar and so no scan resolution.
 */

test.use({ serviceWorkers: 'block' });

const SLIDE = 'colon_he_cptac_coad.jpg';
const OWN = 'my-crop.png';
const OWN_SIZE = 512;

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

/** Pixels of the model's colour (green) on the overlay canvas. */
async function greenPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! !== 0 && d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!) green++;
    }
    return green;
  });
}

/** A 512 x 512 PNG cut from the real example slide, made in the page (no image library). */
async function cropOfExample(page: Page): Promise<Buffer> {
  const jpeg = readFileSync(`examples/pathology/${SLIDE}`).toString('base64');
  const b64 = await page.evaluate(
    async ({ jpeg, size }) => {
      const blob = await (await fetch(`data:image/jpeg;base64,${jpeg}`)).blob();
      const img = await createImageBitmap(blob);
      const c = new OffscreenCanvas(size, size);
      // From the right half of the section, so the image differs from the example's own corner.
      c.getContext('2d')!.drawImage(img, img.width - size - 256, 256, size, size, 0, 0, size, size);
      const png = new Uint8Array(
        await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()
      );
      let s = '';
      for (const b of png) s += String.fromCharCode(b);
      return btoa(s);
    },
    { jpeg, size: OWN_SIZE }
  );
  return Buffer.from(b64, 'base64');
}

async function saveDownload(page: Page, click: () => Promise<void>): Promise<Download> {
  const download = page.waitForEvent('download');
  await click();
  return download;
}

test('a whole-slide run started on the example stops when another slide is opened', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Force the <input type=file> picker and the download fallback, which Playwright can drive.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  // The model runtime is held back until the second slide is open, so the run is still going then.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let asked = 0;
  let served = 0;
  await context.route(/\.wasm(\?.*)?$/, async (route) => {
    asked++;
    await held;
    await route.continue();
    served++;
  });

  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const crop = await cropOfExample(page);

  await page
    .getByRole('region', { name: 'Whole-slide viewer' })
    .getByRole('button', { name: 'Open the example' })
    .click();
  await expect(slideMeta(page)).toContainText(SLIDE);
  const run = panel(page)
    .getByTestId('example-row')
    .getByRole('button', { name: 'Run on whole slide' });
  await expect(run).toBeFocused({ timeout: 10_000 });
  await run.click();
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);

  // Mid-run, a slide of one's own.
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: OWN, buffer: crop, mimeType: 'image/png' });
  await expect(slideMeta(page)).toContainText(OWN);
  await expect(slideMeta(page)).toContainText(`${OWN_SIZE} × ${OWN_SIZE}`);

  // The run stopped with the slide it was on: nothing is under way and no error is shown.
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await expect(panel(page).getByRole('progressbar')).toHaveCount(0);
  await expect(panel(page).getByRole('alert')).toHaveCount(0);

  // Let the held runtime through: the old run, had it kept going, would end now.
  release();
  await expect.poll(() => served, { timeout: 30_000 }).toBe(asked);
  await page.waitForTimeout(5000);
  expect(await greenPixels(page)).toBe(0);
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toHaveCount(0);
  await panel(page).getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('button', { name: /Result JSON/ })).toBeDisabled();
  await expect(panel(page)).toContainText('Run a model to export its result.');

  // A run on the new slide: its Result JSON has this slide's numbers only.
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByLabel('Resolution').fill('4');
  await panel(page).getByRole('button', { name: 'Apply' }).click();
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
  await expect.poll(() => greenPixels(page), { timeout: 60_000 }).toBeGreaterThan(100);
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible();
  const json = await saveDownload(page, () =>
    page.getByRole('button', { name: /Result JSON/ }).click()
  );
  const sidecar = JSON.parse(readFileSync(await json.path()).toString('utf8'));
  expect(sidecar.slide.mpp).toEqual({ x: 4, y: 4, source: 'manual' });
  expect(sidecar.result.roi).toEqual({ x: 0, y: 0, width: OWN_SIZE, height: OWN_SIZE });
  expect(errors).toEqual([]);
});

test('a run that would end while the next slide is still loading gives nothing to either slide', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    // A slow slide: while a gate is set, decoding an image file in the page waits for it.
    const decode = window.createImageBitmap.bind(window);
    const gated = window as unknown as { __pngGate?: Promise<void> | null };
    window.createImageBitmap = ((src: ImageBitmapSource, ...rest: never[]) =>
      src instanceof Blob && gated.__pngGate
        ? gated.__pngGate.then(() => decode(src, ...rest))
        : decode(src, ...rest)) as typeof window.createImageBitmap;
  });
  let releaseRuntime!: () => void;
  const runtimeHeld = new Promise<void>((r) => (releaseRuntime = r));
  let asked = 0;
  let served = 0;
  await context.route(/\.wasm(\?.*)?$/, async (route) => {
    asked++;
    await runtimeHeld;
    await route.continue();
    served++;
  });

  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const crop = await cropOfExample(page);
  await page
    .getByRole('region', { name: 'Whole-slide viewer' })
    .getByRole('button', { name: 'Open the example' })
    .click();
  await expect(slideMeta(page)).toContainText(SLIDE);
  const run = panel(page)
    .getByTestId('example-row')
    .getByRole('button', { name: 'Run on whole slide' });
  await expect(run).toBeFocused({ timeout: 10_000 });
  await run.click();
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);

  // The next slide is chosen, and its decode is held: it is still loading.
  await page.evaluate(() => {
    const w = window as unknown as { __pngGate?: Promise<void>; __releasePng?: () => void };
    w.__pngGate = new Promise<void>((r) => (w.__releasePng = r));
  });
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: OWN, buffer: crop, mimeType: 'image/png' });
  await page.waitForTimeout(500);
  await expect(slideMeta(page)).toContainText(SLIDE);

  // The old run could end now, during the load: it must not.
  releaseRuntime();
  await expect.poll(() => served, { timeout: 30_000 }).toBe(asked);
  await page.waitForTimeout(5000);
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toHaveCount(0);
  expect(await greenPixels(page)).toBe(0);

  // The load ends: nothing from the old run on the new slide.
  await page.evaluate(() => (window as unknown as { __releasePng: () => void }).__releasePng());
  await expect(slideMeta(page)).toContainText(OWN);
  await page.waitForTimeout(1000);
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toHaveCount(0);
  expect(await greenPixels(page)).toBe(0);
  await panel(page).getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('button', { name: /Result JSON/ })).toBeDisabled();
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await expect(panel(page).getByRole('progressbar')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a slide that cannot be opened leaves the run on the open slide going, and its result arrives', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  let releaseRuntime!: () => void;
  const runtimeHeld = new Promise<void>((r) => (releaseRuntime = r));
  let asked = 0;
  await context.route(/\.wasm(\?.*)?$/, async (route) => {
    asked++;
    await runtimeHeld;
    await route.continue();
  });

  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page
    .getByRole('region', { name: 'Whole-slide viewer' })
    .getByRole('button', { name: 'Open the example' })
    .click();
  await expect(slideMeta(page)).toContainText(SLIDE);
  const run = panel(page)
    .getByTestId('example-row')
    .getByRole('button', { name: 'Run on whole slide' });
  await expect(run).toBeFocused({ timeout: 10_000 });
  await run.click();
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);

  // A damaged file is chosen mid-run: it is refused, and the example stays open.
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (
    await chooser
  ).setFiles({ name: 'damaged.png', buffer: Buffer.from('not an image'), mimeType: 'image/png' });
  await expect(panel(page).getByRole('alert').first()).toContainText('damaged.png');
  await expect(slideMeta(page)).toContainText(SLIDE);

  // The run was not stopped: once the runtime arrives, its result is drawn on the example.
  releaseRuntime();
  await expect.poll(() => greenPixels(page), { timeout: 60_000 }).toBeGreaterThan(100);
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible();
  expect(errors).toEqual([]);
});
