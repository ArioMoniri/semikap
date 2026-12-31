import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { blockMeans, deltaE00Pixels, sharpness, summarise } from './fixtures/colour-difference';

/**
 * The pathology viewer's self-tests (#371), run in CI with the rest of the
 * end-to-end suite. Each checks what the viewer shows against a reference
 * made at test time by other means, and fails when a budget is broken.
 *
 * 1. Measurement: a calibration grid (black lines 8 px wide every 200 px,
 *    0.25 µm/px in its TIFF resolution tags, so a 50 µm pitch) is made with
 *    Pillow and opened as a slide. At three zoom levels (fit, 1:1, two steps in), upright, turned and
 *    mirrored, the grid lines are found in the pixels on screen, the ruler is
 *    drawn from the first line found to the last, and it must read the
 *    lines' true distance within 0.5 %. The grid is a measurement target
 *    with a ground truth by construction, like a stage micrometer; it stands
 *    in for no tissue. Then the ruler on the real example section (4 µm/px
 *    from its sidecar) across 200 slide pixels at 1:1.
 * 2. Colour: the real example section at 1:1 with the default display
 *    settings, against the same pixels decoded by Pillow. CIEDE2000 of the
 *    mean colour of each 16 × 16 px block: mean at most 1.0 and 99th
 *    percentile at most 3.0. Pixel by pixel it is logged, not bounded: at
 *    1:1 the view is resampled (about 77 % of the file's sharpness here), so
 *    fine detail differs; the sharpness must stay at 70 % or more.
 * 3. Latency: on the example section and on the GTEx DICOM fixture, the time
 *    from the click or key to a view at rest with every tile in it drawn
 *    (`data-view` "settled", `data-view-loaded` "true"), for opening the
 *    slide, zooming in and panning, against stated budgets with room for a
 *    shared CI runner.
 *
 * Needs python3 with Pillow (the CI e2e job installs it).
 *
 * Real slides: examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD, IDC,
 * CC BY 4.0) and tests/fixtures/pathology/dicom-wsi/gtex (GTEx, IDC, CC BY 4.0).
 */

test.use({ serviceWorkers: 'block' });

const EXAMPLE = 'examples/pathology/colon_he_cptac_coad.jpg';
const EXAMPLE_MPP = (JSON.parse(readFileSync('examples/pathology/colon_he_cptac_coad.json', 'utf8')) as { mpp: number }).mpp;
const GRID = { width: 4000, height: 3000, pitch: 200, line: 8, mpp: 0.25 };
/** Latency budgets, ms: opening a slide to its first full view, a zoom step and a pan step, each until every tile in view is drawn. */
const BUDGET = { open: 6000, zoom: 2500, pan: 2500 };

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

type Pt = [number, number];

function python(args: string[]): Buffer {
  return execFileSync('python3', ['-I', '-B', 'scripts/pathology_self_test.py', ...args], { maxBuffer: 64 << 20 });
}

async function noFilePickerApi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function openPathology(page: Page): Promise<void> {
  await noFilePickerApi(page);
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
}

async function openLocal(page: Page, files: string[]): Promise<void> {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles(files);
}

/** The example section from the Examples list, with its sidecar's 4 µm/px. */
async function openExample(page: Page): Promise<void> {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(slideMeta(page)).toContainText('µm/px');
}

async function settled(page: Page): Promise<void> {
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 60_000 });
  await expect(viewer(page)).toHaveAttribute('data-view-loaded', 'true', { timeout: 60_000 });
}

async function readout(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(p[0], p[1]);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

/** The ruler's reading in µm. */
async function rulerMicrons(page: Page, a: Pt, b: Pt): Promise<number> {
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move(b[0], b[1], { steps: 12 });
  await page.mouse.up();
  const ruler = page.getByRole('status', { name: 'Distance measurement' });
  await expect(ruler).toBeVisible();
  const text = (await ruler.innerText()).trim();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  const m = /^([\d.]+) (mm|µm)$/.exec(text);
  if (!m) throw new Error(`no length in "${text}"`);
  return Number(m[1]) * (m[2] === 'mm' ? 1000 : 1);
}

/** The pixels of a page rectangle as RGBA, from a screenshot (what is on screen, every layer). */
async function screenPixels(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Uint8Array> {
  await page.mouse.move(1, 1);
  const shot = await page.screenshot({ clip, animations: 'disabled' });
  const b64 = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d', { colorSpace: 'srgb' })!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let s = '';
    for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
    return btoa(s);
  }, shot.toString('base64'));
  return Uint8Array.from(Buffer.from(b64, 'base64'));
}

/**
 * The grid's vertical lines on screen in a band of rows clear of horizontal
 * lines: the centre of each, in page px, weighted by darkness, and the row.
 */
function findLines(px: Uint8Array, w: number, h: number, origin: Pt): { xs: number[]; y: number } {
  const lum = (i: number) => 0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]!;
  const dark = (i: number) => 255 - lum(i);
  // The columns the slide covers: some of their pixels are the grid's white. Beside a
  // slide narrower than the view (turned), the viewer's dark background is not a line.
  let cx0 = w;
  let cx1 = -1;
  for (let x = 0; x < w; x++) {
    let white = 0;
    for (let y = 0; y < h; y++) if (lum((y * w + x) * 4) > 200) white++;
    if (white > 0.3 * h) {
      cx0 = Math.min(cx0, x);
      cx1 = Math.max(cx1, x);
    }
  }
  expect(cx1 - cx0, 'the slide on screen').toBeGreaterThan(50);
  const rows = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = cx0; x <= cx1; x++) s += dark((y * w + x) * 4);
    rows[y] = s / (cx1 - cx0 + 1);
  }
  // The longest run of rows that are mostly white: between two horizontal lines.
  let best = [0, 0];
  for (let y = 0, start = -1; y <= h; y++) {
    const clear = y < h && rows[y]! < 96;
    if (clear && start < 0) start = y;
    if (!clear && start >= 0) {
      if (y - start > best[1]! - best[0]!) best = [start, y];
      start = -1;
    }
  }
  const [r0, r1] = [best[0]! + Math.floor((best[1]! - best[0]!) / 4), best[1]! - Math.floor((best[1]! - best[0]!) / 4)];
  expect(r1 - r0, 'a band of rows between two grid lines').toBeGreaterThan(3);
  const cols = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = r0; y < r1; y++) s += dark((y * w + x) * 4);
    cols[x] = s / (r1 - r0);
  }
  const xs: number[] = [];
  for (let x = cx0; x <= cx1; x++) {
    if (cols[x]! < 64) continue;
    let sw = 0;
    let sx = 0;
    const start = x;
    while (x <= cx1 && cols[x]! >= 64) {
      sw += cols[x]!;
      sx += cols[x]! * (x + 0.5);
      x++;
    }
    // A line cut by the clip's or the slide's edge has its centre in the wrong place.
    if (start > cx0 && x <= cx1) xs.push(origin[0] + sx / sw);
  }
  return { xs, y: origin[1] + (r0 + r1) / 2 };
}

test('measurement: the ruler reads a calibration grid within 0.5 %, at three zoom levels, turned and mirrored, and the example at its stated resolution', async ({ page }, info) => {
  test.setTimeout(300_000);
  const grid = info.outputPath('calibration-grid.tif');
  python(['grid', grid, String(GRID.width), String(GRID.height), String(GRID.pitch), String(GRID.line), String(GRID.mpp)]);
  await openPathology(page);
  await openLocal(page, [grid]);
  await expect(slideMeta(page)).toContainText('4,000 × 3,000 px · 1 level · 0.250 µm/px');
  await expect(slideMeta(page)).toContainText('from the slide file');
  const pitchUm = GRID.pitch * GRID.mpp;
  const results: string[] = [];
  const check = async (label: string) => {
    await settled(page);
    const box = (await viewer(page).boundingBox())!;
    // The middle of the viewer, clear of the toolbar and the readouts.
    const clip = { x: Math.round(box.x + box.width * 0.08), y: Math.round(box.y + box.height * 0.3), width: Math.round(box.width * 0.84), height: Math.round(box.height * 0.4) };
    const px = await screenPixels(page, clip);
    const { xs, y } = findLines(px, clip.width, clip.height, [clip.x, clip.y]);
    expect(xs.length, `${label}: grid lines found`).toBeGreaterThanOrEqual(2);
    // Pitches between two lines found, from the lines' median spacing on screen (a
    // faint line at a low zoom may not be found); as many as stay under 1 mm, which
    // the ruler shows to 0.1 µm.
    const gaps = xs.slice(1).map((x, i) => x - xs[i]!).sort((p, q) => p - q);
    const step = gaps[Math.floor(gaps.length / 2)]!;
    let j = 0;
    for (let k = 1; k < xs.length; k++) if (Math.round((xs[k]! - xs[0]!) / step) * pitchUm < 1000) j = k;
    expect(j, `${label}: two grid lines under 1 mm apart`).toBeGreaterThan(0);
    const n = Math.round((xs[j]! - xs[0]!) / step);
    const a: Pt = [xs[0]!, y];
    const b: Pt = [xs[j]!, y];
    const got = await rulerMicrons(page, a, b);
    const want = n * pitchUm;
    results.push(`${label}: ${n} pitches, ${got} µm for ${want} µm (${(((got - want) / want) * 100).toFixed(3)} %)`);
    expect(Math.abs(got - want) / want, `${label}: ruler ${got} µm across ${n} pitches of ${pitchUm} µm`).toBeLessThanOrEqual(0.005);
  };
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await check('fit');
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await check('1:1');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await check('1:1 zoomed in two steps');
  await page.getByRole('button', { name: 'Turn right', exact: true }).click();
  await check('zoomed in, turned right (the ruler runs down the slide)');
  await page.getByRole('button', { name: 'Mirror', exact: true }).click();
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await check('fit, turned right and mirrored');
  console.log(results.join('\n'));

  // The real example section at 1:1: 200 slide pixels across read 200 × its µm/px.
  await openExample(page);
  await expect(slideMeta(page)).toContainText('2,560 × 1,024 px');
  await expect(slideMeta(page)).toContainText('from the sidecar file');
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const c: Pt = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
  const at = await readout(page, [c[0] - 100, c[1]]);
  const to = await readout(page, [c[0] + 100, c[1]]);
  expect([to[0] - at[0], to[1] - at[1]], 'one slide pixel per screen pixel').toEqual([200, 0]);
  const mpp = EXAMPLE_MPP;
  const got = await rulerMicrons(page, [c[0] - 100, c[1]], [c[0] + 100, c[1]]);
  console.log(`example at 1:1: ${got} µm for ${200 * mpp} µm`);
  expect(Math.abs(got - 200 * mpp) / (200 * mpp)).toBeLessThanOrEqual(0.005);
});

test('colour: the example at 1:1 is within mean ΔE00 1.0 and p99 3.0 of the same pixels decoded by Pillow, and at least 70 % as sharp', async ({ page }) => {
  test.setTimeout(180_000);
  await openPathology(page);
  await openExample(page);
  await expect(slideMeta(page)).toContainText('2,560 × 1,024 px');
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const c: Pt = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
  const at = await readout(page, c);
  const off = await readout(page, [c[0] + 100, c[1] + 100]);
  expect([off[0] - at[0], off[1] - at[1]], 'one slide pixel per screen pixel').toEqual([100, 100]);
  const [W, H] = [320, 240];
  const clip = { x: c[0] - W / 2, y: c[1] - H / 2, width: W, height: H };
  const shown = await screenPixels(page, clip);
  // The slide pixel under the clip's top-left pixel is at[] − (W/2, H/2), to within the
  // readout's rounding: the reference is cut 2 px wider on each side and the best of the
  // 25 shifts of up to 2 px is taken (the shift is reported).
  const M = 2;
  const ref = python(['crop', EXAMPLE, String(at[0] - W / 2 - M), String(at[1] - H / 2 - M), String(W + 2 * M), String(H + 2 * M)]);
  // Colour: per 16 × 16 px block, the mean colour on screen against Pillow's, so that
  // a change of colour fails and the view's resampling (below) does not hide it.
  const B = 16;
  let best = { dx: 0, dy: 0, s: { mean: Infinity, p95: 0, p99: 0, max: 0 }, px: { mean: 0, p95: 0, p99: 0, max: 0 }, cut: new Uint8Array(0) };
  for (let dy = -M; dy <= M; dy++) {
    for (let dx = -M; dx <= M; dx++) {
      const cut = new Uint8Array(W * H * 3);
      for (let y = 0; y < H; y++) cut.set(ref.subarray(((y + M + dy) * (W + 2 * M) + M + dx) * 3, ((y + M + dy) * (W + 2 * M) + M + dx + W) * 3), y * W * 3);
      const s = summarise(deltaE00Pixels(blockMeans(shown, 4, W, H, B), 3, blockMeans(cut, 3, W, H, B), 3));
      if (s.mean < best.s.mean) best = { dx, dy, s, px: summarise(deltaE00Pixels(shown, 4, cut, 3)), cut };
    }
  }
  // Detail: the view at 1:1 against the file's own sharpness.
  const sharp = sharpness(shown, 4, W, H) / sharpness(best.cut, 3, W, H);
  const f = (v: { mean: number; p95: number; p99: number; max: number }) => `mean ${v.mean.toFixed(3)}, p95 ${v.p95.toFixed(3)}, p99 ${v.p99.toFixed(3)}, max ${v.max.toFixed(3)}`;
  console.log(
    `ΔE00 against Pillow, ${W} × ${H} px at slide (${at[0] - W / 2}, ${at[1] - H / 2}), best shift (${best.dx}, ${best.dy}). ` +
      `${B} × ${B} px blocks: ${f(best.s)}. Pixel by pixel: ${f(best.px)}. Sharpness ${(100 * sharp).toFixed(1)} % of the file's.`
  );
  expect(Math.abs(best.dx) <= 1 && Math.abs(best.dy) <= 1, 'the view lines up with the slide to within a pixel').toBe(true);
  expect(best.s.mean).toBeLessThanOrEqual(1.0);
  expect(best.s.p99).toBeLessThanOrEqual(3.0);
  // At 1:1 the view is drawn a little softer than the file (it is resampled); it may not get softer still.
  expect(sharp).toBeGreaterThanOrEqual(0.7);
});

/** Watch the viewer: the time from the next trusted pointer or key press to a settled, fully drawn view, ms. */
async function armTimer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __latency: { start: number; end: number } | null };
    w.__latency = null;
    const el = document.querySelector<HTMLElement>('[data-testid="pathology-viewer"]')!;
    let start = 0;
    const onInput = (e: Event) => {
      if (!e.isTrusted || start) return;
      start = e.timeStamp;
      // The view must move before it can settle again.
      el.dataset.latencyArmed = '1';
    };
    window.addEventListener('pointerdown', onInput, { capture: true, once: false });
    window.addEventListener('keydown', onInput, { capture: true, once: false });
    let moved = false;
    const obs = new MutationObserver(() => {
      if (!start) return;
      if (el.dataset.view !== 'settled' || el.dataset.viewLoaded !== 'true') moved = true;
      else if (moved) {
        w.__latency = { start, end: performance.now() };
        obs.disconnect();
        window.removeEventListener('pointerdown', onInput, { capture: true });
        window.removeEventListener('keydown', onInput, { capture: true });
      }
    });
    obs.observe(el, { attributes: true, attributeFilter: ['data-view', 'data-view-loaded'] });
  });
}

async function latency(page: Page): Promise<number> {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __latency: unknown }).__latency !== null), { timeout: 60_000 }).toBe(true);
  return page.evaluate(() => {
    const l = (window as unknown as { __latency: { start: number; end: number } }).__latency;
    return l.end - l.start;
  });
}

const DICOM = ['tests/fixtures/pathology/dicom-wsi/gtex/level-1.dcm', 'tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm'];
for (const slide of [
  { name: 'the example section (JPEG)', example: true, size: '2,560 × 1,024 px' },
  { name: 'the GTEx DICOM fixture (two levels)', example: false, size: '1,920 × 1,440 px' },
]) {
  test(`latency: ${slide.name} opens, zooms and pans within the budgets`, async ({ page }) => {
    test.setTimeout(240_000);
    await openPathology(page);
    await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
    await page.getByRole('radio', { name: slide.example ? 'Examples' : 'Local' }).click();
    // Open: from the click (the example's Open, or Open slide, whose file chooser answers at once) to the first full view.
    await armTimer(page);
    if (slide.example) {
      await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
    } else {
      const chooser = page.waitForEvent('filechooser');
      await panel(page).getByRole('button', { name: 'Open slide' }).click();
      await (await chooser).setFiles(DICOM);
    }
    await expect(slideMeta(page)).toContainText(slide.size);
    const open = await latency(page);
    await settled(page);
    const zoom: number[] = [];
    const pan: number[] = [];
    for (let i = 0; i < 3; i++) {
      await armTimer(page);
      await page.getByRole('button', { name: 'Zoom in' }).click();
      zoom.push(await latency(page));
      await settled(page);
    }
    await page.getByRole('img', { name: 'Slide' }).focus();
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft']) {
      await armTimer(page);
      await page.keyboard.press(key);
      pan.push(await latency(page));
      await settled(page);
    }
    const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
    console.log(`${slide.name}: open ${open.toFixed(0)} ms; zoom ${zoom.map((v) => v.toFixed(0)).join(', ')} ms; pan ${pan.map((v) => v.toFixed(0)).join(', ')} ms`);
    expect(open, 'open to first full view').toBeLessThanOrEqual(BUDGET.open);
    expect(median(zoom), 'zoom step, median of 3').toBeLessThanOrEqual(BUDGET.zoom);
    expect(median(pan), 'pan step, median of 3').toBeLessThanOrEqual(BUDGET.pan);
    expect(Math.max(...zoom, ...pan), 'no step over twice its budget').toBeLessThanOrEqual(2 * BUDGET.pan);
  });
}
