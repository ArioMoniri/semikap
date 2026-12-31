import { readFileSync } from 'node:fs';
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';

/**
 * DICOM whole-slide images in the transfer syntaxes IDC does not publish
 * slides in, end to end: real pixels of a GTEx H&E slide (CC BY 4.0) and of
 * an HTAN-OHSU 16-bit immunofluorescence slide (CC BY 4.0), re-encoded with
 * reference encoders (tests/fixtures/pathology/dicom-wsi/codecs,
 * scripts/build_dicom_wsi_fixture.py --codecs). Their headers hold test
 * markers in place of the patient's name and ID, the accession number and
 * the slide's barcode; none may appear on screen, in the console or in
 * storage.
 *
 * Checked: JPEG-LS, High-Throughput JPEG 2000, JPEG XL and big-endian slides
 * open with the header's size and µm/px, and their top left frame is drawn at
 * 1:1 in the source's colours, with no main-thread task over 100 ms while
 * zooming; a 16-bit JPEG-LS slide shows through the display window, the same
 * window as its uncompressed original, and a manual window changes the view
 * (every tile decoded again in the tile decode workers, no task over 100 ms).
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology/dicom-wsi/codecs';
const SENTINEL = /SENTINEL/;
const LONG_TASK_MS = 100;
interface Fixture {
  file: string;
  tile: [number, number];
  source_frame_mean: number[][];
}
const FIXTURES = (
  JSON.parse(readFileSync(`${DIR}/codecs.json`, 'utf8')) as { fixtures: Fixture[] }
).fixtures;
const fixture = (file: string) => FIXTURES.find((f) => f.file === file)!;

type Pt = [number, number];
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

function watchConsole(page: Page): string[] {
  const lines: string[] = [];
  page.on('console', (m: ConsoleMessage) => lines.push(m.text()));
  page.on('pageerror', (e) => lines.push(`pageerror: ${e.message}`));
  return lines;
}

async function openPathology(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __longTasks: number[] };
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
}

/** The app loads the radiology viewer in the background once the page is
 *  idle, on the same main thread: wait for that, then start counting. */
async function quietThenCount(page: Page): Promise<void> {
  await page.waitForFunction(() => performance.getEntriesByName('tamias:viewer-prewarm').length > 0, null, {
    timeout: 30_000,
  });
  await page.waitForTimeout(2000);
  await page.evaluate(() => {
    (window as unknown as { __longTasks: number[] }).__longTasks = [];
  });
}

async function openLocal(page: Page, files: string[]): Promise<void> {
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles(files.map((f) => `${DIR}/${f}`));
}

async function readout(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(p[0], p[1]);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

async function settled(page: Page): Promise<void> {
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
  await expect(viewer(page)).toHaveAttribute('data-view-loaded', 'true', { timeout: 30_000 });
}

/** Mean RGB of a screen rectangle. */
async function meanOnScreen(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const shot = await page.screenshot({ clip, animations: 'disabled' });
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) {
      sum[0] += d[i]!;
      sum[1] += d[i + 1]!;
      sum[2] += d[i + 2]!;
    }
    return sum.map((v) => v / (d.length / 4));
  }, shot.toString('base64'));
}

/** The screen rectangle of a level-0 rectangle at 1:1, `inset` px inside it. */
async function onScreen(page: Page, x: number, y: number, w: number, h: number, inset = 4) {
  const box = (await viewer(page).boundingBox())!;
  const c: Pt = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
  const at = await readout(page, c);
  await page.mouse.move(box.x + 5, box.y + 5);
  return {
    x: c[0] + (x - at[0]) + inset,
    y: c[1] + (y - at[1]) + inset,
    width: w - 2 * inset,
    height: h - 2 * inset,
  };
}

async function nothingIdentifying(page: Page, lines: string[]): Promise<void> {
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(SENTINEL);
  const stored = await page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  );
  expect(stored).not.toMatch(SENTINEL);
  expect(lines.join('\n')).not.toMatch(SENTINEL);
}

test('JPEG-LS, High-Throughput JPEG 2000, JPEG XL and big-endian DICOM slides open and draw their frames', async ({
  page,
}) => {
  const lines = watchConsole(page);
  await openPathology(page);
  await quietThenCount(page);
  const resetLongTasks = () =>
    page.evaluate(() => {
      (window as unknown as { __longTasks: number[] }).__longTasks = [];
    });
  const longest = async () =>
    Math.max(0, ...(await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks)));
  for (const file of ['he/jpeg-ls.dcm', 'he/htj2k.dcm', 'he/jpeg-xl.dcm', 'he/big-endian.dcm']) {
    await openLocal(page, [file]);
    await expect(slideMeta(page)).toContainText('180 × 170 px · 1 level · 0.494 µm/px');
    await settled(page);
    // The budget is for using the view (opening a slide sets up the panel
    // and the viewer, whatever the format): six zoom-ins, then 1:1.
    await page.waitForTimeout(1000);
    await resetLongTasks();
    for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
    await settled(page);
    expect(await longest(), `${file}: longest main-thread task while zooming (ms)`).toBeLessThan(LONG_TASK_MS);
    // The top left frame (96 × 96 px), at one slide pixel per screen pixel.
    const clip = await onScreen(page, 0, 0, 96, 96);
    const ref = fixture(file).source_frame_mean[0]!;
    // Inside the frame (4 px in) the mean differs a little from the whole frame's.
    await expect
      .poll(
        async () => {
          await settled(page);
          const shown = await meanOnScreen(page, clip);
          return Math.max(...shown.map((v, i) => Math.abs(v - ref[i]!)));
        },
        { message: `${file}: the frame's colours against the source` }
      )
      .toBeLessThan(6);
  }
  await nothingIdentifying(page, lines);
  expect(lines.filter((l) => /pageerror|Tile .* failed|could not be decoded/.test(l))).toEqual([]);
});

test('a 16-bit JPEG-LS DICOM slide shows through the display window, as its uncompressed original does', async ({
  page,
}) => {
  const lines = watchConsole(page);
  await openPathology(page);
  await quietThenCount(page);
  const window = page.getByRole('group', { name: 'Display window' });

  await openLocal(page, ['fl16/uncompressed.dcm']);
  await expect(slideMeta(page)).toContainText('265 × 175 px · 1 level');
  const low = await window.getByLabel('Minimum').inputValue();
  const high = await window.getByLabel('Maximum').inputValue();
  expect(Number(high)).toBeGreaterThan(Number(low));

  await openLocal(page, ['fl16/jpeg-ls.dcm']);
  await expect(slideMeta(page)).toContainText('265 × 175 px · 1 level');
  await expect(window.getByLabel('Minimum')).toHaveValue(low);
  await expect(window.getByLabel('Maximum')).toHaveValue(high);
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await settled(page);
  const clip = await onScreen(page, 0, 0, 265, 175, 8);
  const auto = await meanOnScreen(page, clip);

  // A window four times as wide darkens the view. Every tile is decoded
  // again, in the tile decode workers: no main-thread task over 100 ms.
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    (window as unknown as { __longTasks: number[] }).__longTasks = [];
  });
  await window.getByLabel('Minimum').fill(low);
  await window.getByLabel('Maximum').fill(String(Number(low) + 4 * (Number(high) - Number(low))));
  await window.getByRole('button', { name: 'Apply' }).click();
  await expect
    .poll(async () => {
      await settled(page);
      return (await meanOnScreen(page, clip))[0]!;
    })
    .toBeLessThan(auto[0]! * 0.6);
  const long = await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks);
  expect(Math.max(0, ...long), 'longest main-thread task while the tiles are decoded again (ms)').toBeLessThan(LONG_TASK_MS);
  await window.getByRole('button', { name: 'Automatic' }).click();
  await expect(window.getByLabel('Maximum')).toHaveValue(high);
  await nothingIdentifying(page, lines);
  expect(lines.filter((l) => /pageerror|Tile .* failed|could not be decoded/.test(l))).toEqual([]);
});
