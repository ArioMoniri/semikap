import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Reference and product overlays on a slide (#258, slice V2), on the real
 * example H&E section (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px, 4 µm/px
 * from its sidecar).
 *
 * The overlays:
 * - Reference: G1's GeoJSON fixture on this section
 *   (tests/fixtures/geometry/geojson-colon.geojson: tissue regions, a box
 *   and 17 points, drawn from the slide's own tissue).
 * - Product 1: four points in level-0 pixels
 *   (tests/fixtures/pathology/overlay-points-px.geojson).
 * - Product 2: three points in µm from the top-left corner
 *   (tests/fixtures/pathology/overlay-points-um.geojson).
 * The product files are given product-like file names; neither name is
 * ever shown.
 *
 * Registration is checked by sampling the vector canvas: each product
 * point's marker is found by its colour, and
 * - the cursor readout at the marker's centre reads the point's level-0
 *   pixel (within one screen pixel), at three zoom levels and after every
 *   turn and the mirror;
 * - after a turn or a mirror, each marker is where the turn moves the
 *   upright one about the viewer centre, within 1 px.
 * Then: the key names the layers by place only, each layer hides and shows
 * from the keyboard, the overlays are not unsaved work, and with 20 000
 * polygons and 50 000 points no main-thread task reaches 50 ms while the
 * file is read (in the worker) and drawn, and while the layer is repainted.
 * Frame times while zooming, panning, turning and mirroring are logged with
 * and without the overlay: on a software-rendered test machine the slide's
 * own tile drawing already takes longer than 50 ms a frame.
 */

test.use({ serviceWorkers: 'block' });

const PRODUCT_1 = { rgb: [0x7f, 0xb2, 0xff] as const, file: 'tests/fixtures/pathology/overlay-points-px.geojson' };
const PRODUCT_2 = { rgb: [0xe0, 0x70, 0x3a] as const, file: 'tests/fixtures/pathology/overlay-points-um.geojson' };
const REFERENCE_RGB = [0xf0, 0xe4, 0x42] as const;
const MPP = 4;
const NAMES = ['Vendor Alpha 2.1 cells.geojson', 'Vendor Beta cells.geojson'];

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const legend = (page: Page) => page.getByTestId('pathology-overlay-legend');

type Pt = [number, number];

function pointsOf(file: string, scale = 1): Pt[] {
  const fc = JSON.parse(readFileSync(file, 'utf8')) as { features: { geometry: { coordinates: Pt } }[] };
  return fc.features.map((f) => [f.geometry.coordinates[0] / scale, f.geometry.coordinates[1] / scale]);
}

async function noFilePickerApi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

/** E2E_CPU_THROTTLE=4 slows the page's CPU fourfold (Chrome DevTools throttling), as a slow runner would. */
async function throttleCpu(page: Page): Promise<number> {
  const rate = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (rate > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
  return rate;
}

async function openExample(page: Page): Promise<void> {
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('µm/px');
}

async function openOverlay(
  page: Page,
  button: 'Open reference' | 'Add product',
  file: { name: string; buffer: Buffer },
  units: 'Pixels' | 'µm' = 'Pixels'
): Promise<void> {
  const overlays = panel(page);
  await overlays.getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: units }).click();
  const chooser = page.waitForEvent('filechooser');
  await overlays.getByRole('button', { name: button }).click();
  await (await chooser).setFiles({ ...file, mimeType: 'application/geo+json' });
}

/** Centres of the clusters of pixels of one colour on the vector canvas, in page coordinates. */
async function markers(page: Page, rgb: readonly [number, number, number]): Promise<Pt[]> {
  return page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return [];
    const r = c.getBoundingClientRect();
    const sx = r.width / c.width;
    const sy = r.height / c.height;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const clusters: { x: number; y: number; n: number }[] = [];
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3]! < 200) continue;
        if (Math.hypot(d[i]! - rgb[0], d[i + 1]! - rgb[1], d[i + 2]! - rgb[2]) > 40) continue;
        const hit = clusters.find((k) => Math.hypot(k.x / k.n - x, k.y / k.n - y) < 12);
        if (hit) {
          hit.x += x;
          hit.y += y;
          hit.n++;
        } else clusters.push({ x, y, n: 1 });
      }
    }
    // Pixel (x, y) covers [x, x + 1): its centre is x + 0.5.
    return clusters.filter((k) => k.n >= 8).map((k) => [r.left + (k.x / k.n + 0.5) * sx, r.top + (k.y / k.n + 0.5) * sy] as [number, number]);
  }, rgb);
}

/** Pixels of one colour on the vector canvas. */
async function inkOf(page: Page, rgb: readonly [number, number, number]): Promise<number> {
  return page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 200 && Math.hypot(d[i]! - rgb[0], d[i + 1]! - rgb[1], d[i + 2]! - rgb[2]) <= 40) n++;
    return n;
  }, rgb);
}

/** Pixels with any ink on the vector canvas. */
async function anyInk(page: Page): Promise<number> {
  // A named script, so a long-animation-frame entry says when the time is this readback.
  return page.evaluate(`(() => {
    const c = document.querySelector('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  })()
//# sourceURL=e2e-any-ink.js`) as Promise<number>;
}

/** Wait until a colour's markers stop moving between frames: `count` of
 *  them, or, with `{ atLeast }`, as many as are on screen once they rest. */
async function settledMarkers(
  page: Page,
  rgb: readonly [number, number, number],
  count: number | { atLeast: number }
): Promise<Pt[]> {
  let last = '';
  let now: Pt[] = [];
  // The view is final only when the viewer says so: pixels that stay the same
  // between two reads can be one frame from the middle of a zoom, held on
  // screen while frames come late.
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
  await expect
    .poll(
      async () => {
        await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
        now = await markers(page, rgb);
        const key = JSON.stringify(now.map((p) => p.map((v) => v.toFixed(2))));
        const same =
          key === last && (typeof count === 'number' ? now.length === count : now.length >= count.atLeast);
        last = key;
        return same;
      },
      { intervals: [400], timeout: 20_000 }
    )
    .toBe(true);
  return now;
}

async function readout(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(p[0], p[1]);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

/** Where a screen point goes when the view is mirrored, then turned clockwise, about the centre. */
function moved(p: Pt, c: Pt, rotation: number, mirrored: boolean): Pt {
  let dx = p[0] - c[0];
  const dy = p[1] - c[1];
  if (mirrored) dx = -dx;
  const turns = (((rotation / 90) % 4) + 4) % 4;
  let v: Pt = [dx, dy];
  for (let i = 0; i < turns; i++) v = [-v[1], v[0]];
  return [c[0] + v[0], c[1] + v[1]];
}

/** Match each found marker to the nearest expected one. */
function nearest(found: Pt[], want: Pt): { at: Pt; d: number } {
  let best = { at: found[0]!, d: Infinity };
  for (const f of found) {
    const d = Math.hypot(f[0] - want[0], f[1] - want[1]);
    if (d < best.d) best = { at: f, d };
  }
  return best;
}

/** Screen pixels per level-0 pixel, from two markers and their level-0 points. */
const screenScale = (a: Pt, b: Pt, la: Pt, lb: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.hypot(la[0] - lb[0], la[1] - lb[1]);

/** For every marker on screen: the readout at its centre is its level-0 point, within a screen pixel. */
async function checkReadouts(page: Page, found: Pt[], level0: Pt[], scale: number, label: string): Promise<number> {
  const box = (await viewer(page).boundingBox())!;
  const inside = (p: Pt) => p[0] > box.x + 60 && p[0] < box.x + box.width - 60 && p[1] > box.y + 60 && p[1] < box.y + box.height - 160;
  // One screen pixel in level-0 pixels, plus the readout's rounding.
  const tol = 1 / scale + 0.5;
  let checked = 0;
  for (const p of found.filter(inside)) {
    const got = await readout(page, p);
    const best = level0.map((q) => Math.hypot(q[0] - got[0], q[1] - got[1])).reduce((a, b) => Math.min(a, b), Infinity);
    expect(best, `${label}: readout ${got} at a marker`).toBeLessThanOrEqual(tol);
    checked++;
  }
  return checked;
}

test('overlays stay on their slide pixels at three zoom levels, turned and mirrored; µm files land on the same pixels', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const offOrigin: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !u.protocol.startsWith('blob') && !u.protocol.startsWith('data')) offOrigin.push(u.hostname);
  });
  await noFilePickerApi(page);
  await openExample(page);
  await throttleCpu(page);

  // No viewer rebuild while overlays come and go: the same OpenSeadragon canvas throughout.
  await page.evaluate(() => {
    (document.querySelector('[data-testid="pathology-overlay-canvas"]')!.parentElement as HTMLElement & { __mark?: number }).__mark = 258;
  });

  await openOverlay(page, 'Open reference', { name: 'reference.geojson', buffer: readFileSync('tests/fixtures/geometry/geojson-colon.geojson') });
  await openOverlay(page, 'Add product', { name: NAMES[0]!, buffer: readFileSync(PRODUCT_1.file) });
  await openOverlay(page, 'Add product', { name: NAMES[1]!, buffer: readFileSync(PRODUCT_2.file) }, 'µm');
  await expect(legend(page).getByRole('checkbox')).toHaveCount(3);
  await expect(legend(page)).not.toContainText('reading');

  // Named by place, never by product or file name.
  await expect(legend(page).getByRole('listitem')).toHaveText(['Reference', 'Product 1', 'Product 2']);
  const text = await page.evaluate(() => document.body.innerText);
  for (const n of NAMES) {
    expect(text).not.toContain(n);
    expect(text).not.toContain(n.split(' ').slice(0, 2).join(' '));
  }

  const p1 = pointsOf(PRODUCT_1.file);
  const p2 = pointsOf(PRODUCT_2.file, MPP);
  // The reference is drawn too.
  await expect.poll(() => inkOf(page, REFERENCE_RGB)).toBeGreaterThan(500);

  // Three zoom levels, upright: the readout under every marker is its point.
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  const zooms: { scale: number; checked: number }[] = [];
  for (const step of [0, 1, 2]) {
    if (step > 0) {
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await page.getByRole('button', { name: 'Zoom in' }).click();
    }
    await page.mouse.move(5, 5);
    // How many markers stay on screen is known once the zoom has come to
    // rest; counting them while it still moves raced the animation.
    const found = await settledMarkers(page, PRODUCT_1.rgb, { atLeast: step === 0 ? 4 : 2 });
    // The scale from the readouts of the two markers farthest apart.
    const a = found[0]!;
    const b = found[found.length - 1]!;
    const la = await readout(page, a);
    const lb = await readout(page, b);
    const scale = screenScale(a, b, la, lb);
    const checked = await checkReadouts(page, found, p1, scale, `zoom ${step}`);
    zooms.push({ scale, checked });
  }
  expect(zooms[1]!.scale).toBeGreaterThan(zooms[0]!.scale * 1.4);
  expect(zooms[2]!.scale).toBeGreaterThan(zooms[1]!.scale * 1.4);
  expect(zooms.every((z) => z.checked >= 1)).toBe(true);
  console.log(`zoom levels (screen px per level-0 px, markers checked): ${JSON.stringify(zooms)}`);

  // Back to the whole slide, small enough to fit at every quarter turn.
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.mouse.move(5, 5);
  const box = (await viewer(page).boundingBox())!;
  const centre: Pt = [box.x + box.width / 2, box.y + box.height / 2];
  const upright1 = await settledMarkers(page, PRODUCT_1.rgb, 4);
  const upright2 = await settledMarkers(page, PRODUCT_2.rgb, 3);
  const s = screenScale(upright1[0]!, upright1[1]!, await readout(page, upright1[0]!), await readout(page, upright1[1]!));
  await checkReadouts(page, upright1, p1, s, 'upright');
  // Product 2 was written in µm: its markers read the µm divided by 4 µm/px.
  await checkReadouts(page, upright2, p2, s, 'upright, µm');
  const inkUpright = await inkOf(page, REFERENCE_RGB);

  const slide = page.getByRole('img', { name: 'Slide' });
  const views: [string, number, boolean][] = [
    [']', 90, false],
    [']', 180, false],
    [']', 270, false],
    ['m', 90, true],
    [']', 180, true],
    ['[', 90, true],
  ];
  const worst: number[] = [];
  for (const [key, rotation, mirrored] of views) {
    await slide.focus();
    await page.keyboard.press(key);
    await page.mouse.move(5, 5);
    for (const [layer, upright, level0] of [
      [PRODUCT_1, upright1, p1],
      [PRODUCT_2, upright2, p2],
    ] as const) {
      const now = await settledMarkers(page, layer.rgb, upright.length);
      for (const u of upright) {
        const want = moved(u, centre, rotation, mirrored);
        const hit = nearest(now, want);
        worst.push(hit.d);
        expect(hit.d, `${rotation}°${mirrored ? ' mirrored' : ''}: marker off by ${hit.d.toFixed(2)} px`).toBeLessThanOrEqual(1);
      }
      await checkReadouts(page, now, level0, s, `${rotation}°${mirrored ? ' mirrored' : ''}`);
    }
    // The reference outlines are all still drawn (a turn neither drops nor doubles them).
    const ink = await inkOf(page, REFERENCE_RGB);
    expect(ink / inkUpright).toBeGreaterThan(0.85);
    expect(ink / inkUpright).toBeLessThan(1.15);
  }
  console.log(`largest marker offset after a turn or mirror: ${Math.max(...worst).toFixed(2)} px`);

  // Keyboard: Tab from the reference's box to Product 1's, Space hides it and shows it again.
  await legend(page).getByRole('checkbox', { name: 'Reference' }).focus();
  await page.keyboard.press('Tab');
  const box1 = legend(page).getByRole('checkbox', { name: 'Product 1' });
  await expect(box1).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box1).not.toBeChecked();
  await expect.poll(async () => (await markers(page, PRODUCT_1.rgb)).length).toBe(0);
  expect((await markers(page, PRODUCT_2.rgb)).length).toBe(3);
  await page.keyboard.press('Space');
  await expect(box1).toBeChecked();
  await expect.poll(async () => (await markers(page, PRODUCT_1.rgb)).length).toBe(4);

  // Fit to overlays goes to the shapes, upright or not.
  await panel(page).getByRole('button', { name: 'Fit to overlays' }).click();
  await expect.poll(async () => (await markers(page, PRODUCT_1.rgb)).length).toBe(4);

  // The viewer was never rebuilt.
  expect(
    await page.evaluate(() => (document.querySelector('[data-testid="pathology-overlay-canvas"]')!.parentElement as HTMLElement & { __mark?: number }).__mark)
  ).toBe(258);

  // Read-only: no question before a reload.
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.accept();
  });
  await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
  expect(offOrigin).toEqual([]);
  expect(errors).toEqual([]);
});

/** Hold back each animation frame by `window.__lateFrames` ms (0: off), as a runner whose graphics process is behind does. */
const LATE_FRAMES = `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  window.__lateFrames = 0;
  window.requestAnimationFrame = (cb) => raf((t) => {
    if (!window.__lateFrames) return cb(t);
    setTimeout(() => raf(cb), window.__lateFrames);
  });
})();
//# sourceURL=e2e-late-frames.js`;

test('frames that come late: markers are read once the view has settled, and the overlay is drawn for it', async ({ page }) => {
  // CI (#334) read a marker 42 px from its point after a zoom: two reads of the
  // canvas 400 ms apart saw the same frame from the middle of the zoom, and the
  // readout came after the zoom had finished. Here every frame comes 600 ms late.
  test.setTimeout(240_000);
  await page.addInitScript({ content: LATE_FRAMES });
  await noFilePickerApi(page);
  await openExample(page);
  await throttleCpu(page);
  await openOverlay(page, 'Add product', { name: 'cells.geojson', buffer: readFileSync(PRODUCT_1.file) });
  await expect(legend(page)).not.toContainText('reading');
  const p1 = pointsOf(PRODUCT_1.file);
  for (let run = 0; run < 3; run++) {
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.mouse.move(5, 5);
    await settledMarkers(page, PRODUCT_1.rgb, { atLeast: 4 });
    await page.evaluate(() => ((window as unknown as { __lateFrames: number }).__lateFrames = 600));
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.mouse.move(5, 5);
    const found = await settledMarkers(page, PRODUCT_1.rgb, { atLeast: 2 });
    // Settled means drawn for the view now: a fresh repaint moves nothing.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(1500);
    const again = await markers(page, PRODUCT_1.rgb);
    for (const p of found) expect(nearest(again, p).d, `run ${run}: a marker moved on a fresh repaint`).toBeLessThanOrEqual(1);
    const a = found[0]!;
    const b = found[found.length - 1]!;
    const scale = screenScale(a, b, await readout(page, a), await readout(page, b));
    expect(await checkReadouts(page, found, p1, scale, `late frames, run ${run}`)).toBeGreaterThanOrEqual(1);
    await page.evaluate(() => ((window as unknown as { __lateFrames: number }).__lateFrames = 0));
  }
});

test('non-square pixels: a µm file lands x by 4 µm/px and y by 8 µm/px', async ({ page }) => {
  await noFilePickerApi(page);
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles('tests/fixtures/pathology/colon_aniso_4x8.tif');
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 × 8.000 µm/px');

  // Level-0 (96, 64), (288, 192), (192, 128) of the 384 × 256 slide, written in µm.
  const level0: Pt[] = [
    [96, 64],
    [288, 192],
    [192, 128],
  ];
  const fc = {
    type: 'FeatureCollection',
    features: level0.map(([x, y]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [x * 4, y * 8] }, properties: {} })),
  };
  await openOverlay(page, 'Add product', { name: 'cells.geojson', buffer: Buffer.from(JSON.stringify(fc)) }, 'µm');
  await page.mouse.move(5, 5);
  const found = await settledMarkers(page, PRODUCT_1.rgb, 3);
  const s = screenScale(found[0]!, found[1]!, await readout(page, found[0]!), await readout(page, found[1]!));
  expect(await checkReadouts(page, found, level0, s, 'aniso')).toBe(3);
  // Read with the x value on both axes, (192, 128) would be at y 256, off the slide.
});

/** Frame times and long tasks while the view is zoomed, panned, turned and mirrored from the keyboard. */
async function moveAround(page: Page): Promise<{ p50: number; p95: number; frames: number; long: number[] }> {
  const from = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] };
    w.__frames = [];
    let last = performance.now();
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (w.__frames.length < 100_000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return performance.now();
  });
  await page.getByRole('img', { name: 'Slide' }).focus();
  for (const key of ['=', '=', '=', 'ArrowRight', 'ArrowDown', ']', 'm', '-', '-', 'ArrowLeft', '[', 'm', '=', '=', '0']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  return page.evaluate((from) => {
    const w = window as unknown as { __long: { start: number; duration: number }[]; __frames: number[] };
    const f = w.__frames.slice(1).sort((a, b) => a - b);
    w.__frames = [];
    return {
      p50: f[Math.floor(f.length / 2)] ?? 0,
      p95: f[Math.floor(f.length * 0.95)] ?? 0,
      frames: f.length,
      long: w.__long.filter((l) => l.start >= from).map((l) => l.duration),
    };
  }, from);
}

/**
 * Wait until the page has run no long task for 1.5 s: the slide's own
 * drawing after a move (its zoom springs back, tiles arrive) is over, so a
 * window opened now holds only what it measures. On a slow machine that
 * takes longer than any fixed wait.
 */
async function quiet(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const now = performance.now();
          const long = (window as unknown as { __long: { start: number; duration: number }[] }).__long;
          return now > 1500 && long.every((l) => l.start + l.duration < now - 1500);
        }),
      { intervals: [500], timeout: 90_000 }
    )
    .toBe(true);
}

/**
 * The page's long tasks, and its long animation frames with the scripts that
 * ran in them (invoker, source URL and function, time), so a long task can be
 * put down to the code that ran. Named, so its own time is attributed to it.
 */
const LONG_TASK_OBSERVER = `(() => {
  window.__long = [];
  window.__loaf = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__long.push({ start: e.startTime, duration: e.duration });
  }).observe({ type: 'longtask', buffered: true });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 50) continue;
        window.__loaf.push({
          start: Math.round(e.startTime),
          duration: Math.round(e.duration),
          blocking: Math.round(e.blockingDuration),
          render: e.renderStart ? Math.round(e.startTime + e.duration - e.renderStart) : 0,
          scripts: e.scripts.map((x) => ({
            invoker: x.invokerType + ':' + x.invoker,
            source: (x.sourceURL || '').split('/').pop() + (x.sourceFunctionName ? ' ' + x.sourceFunctionName : '') + (x.sourceCharPosition >= 0 ? ':' + x.sourceCharPosition : ''),
            duration: Math.round(x.duration),
            layout: Math.round(x.forcedStyleAndLayoutDuration),
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
})();
//# sourceURL=e2e-long-task-observer.js`;

/** Long animation frames that overlap [from, to], with their scripts. */
const framesIn = (page: Page, from: number, to: number) =>
  page.evaluate(
    ({ from, to }) =>
      (window as unknown as { __loaf: { start: number; duration: number }[] }).__loaf.filter((l) => l.start < to && l.start + l.duration > from),
    { from, to }
  );

const longSince = (page: Page, from: number) =>
  page.evaluate((from) => (window as unknown as { __long: { start: number; duration: number }[] }).__long.filter((l) => l.start >= from), from);

test('20 000 polygons and 50 000 points: read off the main thread, drawn without a task of 50 ms or more', async ({ page }, info) => {
  test.setTimeout(480_000);
  await page.addInitScript({ content: LONG_TASK_OBSERVER });
  await noFilePickerApi(page);
  await openExample(page);
  const throttle = await throttleCpu(page);

  // 20 000 hexagons (10 px across) and 50 000 points over the section, from a fixed seed,
  // written to disk so the browser reads the file as a person's file would be read.
  let seed = 258;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const features: unknown[] = [];
  for (let i = 0; i < 20_000; i++) {
    const cx = 20 + rnd() * 2520;
    const cy = 20 + rnd() * 984;
    const ring = Array.from({ length: 6 }, (_, k) => [Math.round((cx + 5 * Math.cos((k * Math.PI) / 3)) * 100) / 100, Math.round((cy + 5 * Math.sin((k * Math.PI) / 3)) * 100) / 100]);
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] }, properties: {} });
  }
  const pts = Array.from({ length: 50_000 }, () => [Math.round((1 + rnd() * 2557) * 10) / 10, Math.round((1 + rnd() * 1021) * 10) / 10]);
  features.push({ type: 'Feature', geometry: { type: 'MultiPoint', coordinates: pts }, properties: {} });
  const big = info.outputPath('many-shapes.geojson');
  writeFileSync(big, JSON.stringify({ type: 'FeatureCollection', features }));

  // The same moves with no overlay first: what the slide's own drawing costs on this machine.
  await page.waitForTimeout(1500);
  const baseline = await moveAround(page);

  // Reading, checking, packing and indexing the file: in the worker.
  await quiet(page);
  const t0 = await page.evaluate(() => performance.now());
  await panel(page).getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: 'Pixels' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Add product' }).click();
  await (await chooser).setFiles(big);
  const product = legend(page).getByRole('checkbox', { name: 'Product 1' });
  await expect(product).toBeVisible({ timeout: 60_000 });
  await expect(legend(page)).not.toContainText('reading', { timeout: 60_000 });
  const tRead = await page.evaluate(() => performance.now());
  const onLoad = await longSince(page, t0);

  // Repaints of the vector layer alone (the slide's tiles are not redrawn):
  // all 70 000 on screen (density cells), then zoomed in (outlines and markers).
  // Each window starts once the zoom has settled, so it holds the layer's own repaints only.
  const onRepaint: { start: number; duration: number }[] = [];
  const modes: string[] = [];
  const frames: unknown[] = [];
  for (const zoom of [0, 3]) {
    for (let i = 0; i < zoom; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.waitForTimeout(500);
    await quiet(page);
    const from = await page.evaluate(() => performance.now());
    for (let i = 0; i < 4; i++) {
      await product.focus();
      await page.keyboard.press('Space');
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(300);
    const to = await page.evaluate(() => performance.now());
    const long = (await longSince(page, from)).filter((l) => l.start < to);
    onRepaint.push(...long);
    if (long.length) frames.push(...(await framesIn(page, from, to)));
    modes.push(`zoom in ×${zoom}: ${await anyInk(page)} px of ink`);
  }
  await expect(product).toBeChecked();
  expect(await anyInk(page)).toBeGreaterThan(1000);
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await page.waitForTimeout(1500);

  // The same moves with the overlay on.
  const withShapes = await moveAround(page);
  console.log(
    `CPU ×${throttle}: read and first drawn in ${(tRead - t0).toFixed(0)} ms; long tasks while reading: ${JSON.stringify(onLoad)}; ` +
      `while repainting the layer: ${JSON.stringify(onRepaint)} (${modes.join(', ')}); ` +
      `moving, no overlay: ${JSON.stringify(baseline)}; moving, 70 000 shapes: ${JSON.stringify(withShapes)}`
  );
  // What ran in any long frame of the windows: the cause, when a window fails.
  for (const f of frames) console.log(`long animation frame while repainting: ${JSON.stringify(f)}`);
  expect(onLoad).toEqual([]);
  expect(onRepaint).toEqual([]);
});
