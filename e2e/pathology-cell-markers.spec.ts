import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Cell markers on the GPU (#369), on the real example H&E section
 * (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px, 4 µm/px from its sidecar).
 *
 * - Registration: 25 000 points on a 10-pixel grid (more than the 20 000
 *   that send a layer's points to the GPU), and every fifth row and column
 *   of them as the reference, which the 2D layer draws. Upright, turned and
 *   mirrored: each 2D marker has a GPU marker within 1.5 screen px (the GPU's
 *   markers are not antialiased), with a mean offset under 0.25 px, and the
 *   GPU markers near the centre read their grid point in the cursor readout.
 * - Budget: 1 000 000 and then 2 000 000 points over the section, from a
 *   fixed seed, read from a file as a person's file is. The GPU work, from
 *   making the WebGL context to each frame's drawing, is in the cell worker.
 *   On the main thread: while the view is zoomed, panned, turned and
 *   mirrored, the layer's time per frame is at most 8 ms at the 95th
 *   percentile; handing the layer to the worker takes under 50 ms; showing
 *   and hiding it runs no task of 100 ms or more. Every level of detail is
 *   used (counts, dots, markers).
 *
 * Long tasks while the file is read and while the view moves are logged,
 * with the same moves on the slide alone. They are not bounded here: on a
 * software-rendered test machine the GPU's work runs on the same cores as
 * the slide's own drawing, and how much that slows the page depends on what
 * else the machine runs.
 */

test.use({ serviceWorkers: 'block' });

const PRODUCT_1 = [0x7f, 0xb2, 0xff] as const;
const REFERENCE = [0xf0, 0xe4, 0x42] as const;

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const legend = (page: Page) => page.getByTestId('pathology-overlay-legend');
const cellCanvas = (page: Page) => page.getByTestId('pathology-cell-canvas');

type Pt = [number, number];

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

async function addLayer(page: Page, path: string, as: 'Product 1' | 'Reference' = 'Product 1'): Promise<void> {
  await panel(page).getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: 'Pixels' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: as === 'Reference' ? 'Open reference' : 'Add product' }).click();
  await (await chooser).setFiles(path);
  await expect(legend(page).getByRole('checkbox', { name: as })).toBeVisible({ timeout: 120_000 });
  await expect(legend(page)).not.toContainText('reading', { timeout: 120_000 });
}

/** A file of points as one MultiPoint feature. */
function writePoints(path: string, pts: Pt[]): void {
  writeFileSync(path, JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'MultiPoint', coordinates: pts }, properties: {} }] }));
}

/** Centres of the clusters of one colour on the GPU canvas (or the 2D vector canvas), in page coordinates. */
async function markers(page: Page, rgb: readonly [number, number, number], testId = 'pathology-cell-canvas', edge = 0): Promise<Pt[]> {
  return page.evaluate(([rgb, testId, edge]) => {
    const gl = document.querySelector<HTMLCanvasElement>(`[data-testid="${testId}"]`);
    if (!gl || gl.width === 0) return [];
    // The GPU canvas keeps its drawing buffer: copy it to read its pixels.
    const c = document.createElement('canvas');
    c.width = gl.width;
    c.height = gl.height;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(gl, 0, 0);
    const r = gl.getBoundingClientRect();
    const sx = r.width / c.width;
    const sy = r.height / c.height;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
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
    // With `edge`, markers that close to the canvas edge are left out: one cut by the edge can join its neighbour's pixels.
    return clusters
      .filter((k) => k.n >= 8)
      .map((k) => [k.x / k.n + 0.5, k.y / k.n + 0.5] as [number, number])
      .filter(([x, y]) => x >= edge && y >= edge && x <= c.width - edge && y <= c.height - edge)
      .map(([x, y]) => [r.left + x * sx, r.top + y * sy] as [number, number]);
  }, [rgb, testId, edge] as const);
}

async function settled(page: Page): Promise<void> {
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 60_000 });
}

async function readout(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(p[0], p[1]);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

test('25 000 points on the GPU: markers read their grid points and sit on the 2D layer\'s markers, upright, turned and mirrored', async ({ page }, info) => {
  test.setTimeout(240_000);
  await noFilePickerApi(page);
  await openExample(page);
  // Grid points at pixel centres, 10 px apart: (5.5 + 10 i, 5.5 + 10 j), 250 × 100 of them.
  const pts: Pt[] = [];
  for (let j = 0; j < 100; j++) for (let i = 0; i < 250; i++) pts.push([5.5 + 10 * i, 5.5 + 10 * j]);
  const file = info.outputPath('grid-points.geojson');
  writePoints(file, pts);
  // The reference: every fifth column and row of the same grid, 1 000 points, drawn by the 2D layer.
  const ref = info.outputPath('grid-reference.geojson');
  writePoints(ref, pts.filter((_, k) => (k % 250) % 5 === 0 && Math.floor(k / 250) % 5 === 0));
  await addLayer(page, ref, 'Reference');
  await addLayer(page, file);
  await expect(cellCanvas(page)).toBeAttached();
  // Zoomed in until markers are 40 screen px apart or more.
  const slide = page.getByRole('img', { name: 'Slide' });
  await slide.focus();
  for (let i = 0; i < 7; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  for (const [label, keys] of [
    ['upright', []],
    ['turned clockwise', [']']],
    ['turned and mirrored', ['m']],
    ['turned twice more and mirrored back', [']', ']', 'm']],
  ] as const) {
    await slide.focus();
    for (const k of keys) await page.keyboard.press(k);
    await settled(page);
    await expect(cellCanvas(page)).toHaveAttribute('data-mode', 'markers');
    const box = (await viewer(page).boundingBox())!;
    const centre: Pt = [box.x + box.width / 2, box.y + box.height / 2];
    const found = (await markers(page, PRODUCT_1)).sort((a, b) => Math.hypot(a[0] - centre[0], a[1] - centre[1]) - Math.hypot(b[0] - centre[0], b[1] - centre[1]));
    expect(found.length, `${label}: markers on screen`).toBeGreaterThan(20);
    // Each 2D marker has a GPU marker on it.
    const flat = await markers(page, REFERENCE, 'pathology-vector-canvas', 32);
    expect(flat.length, `${label}: 2D markers on screen`).toBeGreaterThan(5);
    const off = flat.map((f) => {
      const g = found.reduce((a, b) => (Math.hypot(b[0] - f[0], b[1] - f[1]) < Math.hypot(a[0] - f[0], a[1] - f[1]) ? b : a));
      return [g[0] - f[0], g[1] - f[1]] as const;
    });
    const worst = Math.max(...off.map(([dx, dy]) => Math.hypot(dx, dy)));
    const mean = (i: 0 | 1) => off.reduce((n, o) => n + o[i], 0) / off.length;
    console.log(`${label}: ${off.length} 2D markers; GPU marker offset mean (${mean(0).toFixed(3)}, ${mean(1).toFixed(3)}) px, farthest ${worst.toFixed(3)} px`);
    // The GPU's markers are not antialiased, so each lands on whole pixels; the 2D layer's are.
    expect(worst, `${label}: farthest GPU marker from a 2D marker, screen px`).toBeLessThanOrEqual(1.5);
    expect(Math.abs(mean(0)), `${label}: mean x offset`).toBeLessThanOrEqual(0.25);
    expect(Math.abs(mean(1)), `${label}: mean y offset`).toBeLessThanOrEqual(0.25);
    for (const p of found.slice(0, 6)) {
      const [x, y] = await readout(page, p);
      // The nearest grid point's pixel; the readout is the pixel under the cursor.
      const gi = Math.round((x - 5) / 10);
      const gj = Math.round((y - 5) / 10);
      expect(Math.abs(x - (5 + 10 * gi)), `${label}: x of the marker at ${p.map((v) => v.toFixed(1))}`).toBeLessThanOrEqual(1);
      expect(Math.abs(y - (5 + 10 * gj)), `${label}: y of the marker at ${p.map((v) => v.toFixed(1))}`).toBeLessThanOrEqual(1);
    }
  }
  // Hide and show from the keyboard.
  const product = legend(page).getByRole('checkbox', { name: 'Product 1' });
  await product.focus();
  await page.keyboard.press('Space');
  await expect(product).not.toBeChecked();
  await expect.poll(async () => (await markers(page, PRODUCT_1)).length).toBe(0);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await markers(page, PRODUCT_1)).length).toBeGreaterThan(20);
});

/**
 * The page's long tasks, and its long animation frames with the scripts that
 * ran in them, so a long task can be put down to the code that ran. Named, so
 * its own time is attributed to it.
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

/** Wait until the page has run no long task for 1.5 s. */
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

/** The GPU layer's own time per frame while the view is zoomed, panned, turned and mirrored from the keyboard. */
async function moveAround(page: Page): Promise<{ samples: number; p50: number; p95: number; max: number; modes: Record<string, number>; long: number[] }> {
  const from = await page.evaluate(() => {
    const w = window as unknown as { __cell: { ms: number; mode: string }[]; __cellStop: boolean };
    w.__cell = [];
    w.__cellStop = false;
    let last = '';
    const tick = () => {
      const d = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-cell-canvas"]')?.dataset;
      if (d && d.frames !== last) {
        last = d.frames ?? '';
        w.__cell.push({ ms: Number(d.frameMs), mode: d.mode ?? '' });
      }
      if (!w.__cellStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return performance.now();
  });
  await page.getByRole('img', { name: 'Slide' }).focus();
  // The whole section (counts), in a little, turned, mirrored and panned (dots), back again.
  for (const key of ['=', '=', '=', 'ArrowRight', 'ArrowDown', ']', 'm', '-', '-', 'ArrowLeft', '[', 'm']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  // 1:1, then in to the deepest zoom (markers), panned and turned there, then home.
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  for (let i = 0; i < 10; i++) {
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.waitForTimeout(250);
  }
  await page.getByRole('img', { name: 'Slide' }).focus();
  for (const key of ['ArrowUp', 'ArrowLeft', ']', 'm', 'ArrowDown', '0']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  await settled(page);
  return page.evaluate((from) => {
    const w = window as unknown as { __cell: { ms: number; mode: string }[]; __cellStop: boolean; __long: { start: number; duration: number }[] };
    w.__cellStop = true;
    const ms = w.__cell.map((c) => c.ms).sort((a, b) => a - b);
    return {
      samples: ms.length,
      p50: ms[Math.floor(ms.length / 2)] ?? 0,
      p95: ms[Math.floor(ms.length * 0.95)] ?? 0,
      max: ms[ms.length - 1] ?? 0,
      modes: w.__cell.reduce<Record<string, number>>((m, c) => ({ ...m, [c.mode]: (m[c.mode] ?? 0) + 1 }), {}),
      long: w.__long.filter((l) => l.start >= from).map((l) => Math.round(l.duration)),
    };
  }, from);
}

/** The longest time one of the app's own scripts ran in any long frame of [from, to], ms (not the test's own scripts). */
async function longestAppScript(page: Page, from: number, to: number): Promise<{ ms: number; frames: unknown[] }> {
  const frames = (await framesIn(page, from, to)) as unknown as { scripts: { source: string; duration: number }[] }[];
  let ms = 0;
  for (const f of frames) for (const x of f.scripts) if (/\.js/.test(x.source) && !x.source.startsWith('e2e-')) ms = Math.max(ms, x.duration);
  return { ms, frames };
}

for (const count of [1_000_000, 2_000_000]) {
  test(`${count.toLocaleString('en')} points: the layer takes at most 8 ms of each frame (p95) and under 50 ms to hand to its worker`, async ({ page }, info) => {
    test.setTimeout(600_000);
    await page.addInitScript({ content: LONG_TASK_OBSERVER });
    await noFilePickerApi(page);
    await openExample(page);
    const throttle = await throttleCpu(page);
    let seed = 369;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const pts: Pt[] = Array.from({ length: count }, () => [Math.round((1 + rnd() * 2557) * 10) / 10, Math.round((1 + rnd() * 1021) * 10) / 10]);
    const file = info.outputPath('many-points.geojson');
    writePoints(file, pts);

    // The same moves with no layer first: what the slide's own drawing costs on this machine.
    await page.waitForTimeout(1500);
    await quiet(page);
    const baseline = await moveAround(page);

    // Reading, checking, packing, sorting and counting in the worker; uploading in slices.
    await quiet(page);
    const t0 = await page.evaluate(() => performance.now());
    await addLayer(page, file);
    await expect(cellCanvas(page)).toHaveAttribute('data-cells', String(count), { timeout: 60_000 });
    await settled(page);
    const tShown = await page.evaluate(() => performance.now());
    const onLoad = await longSince(page, t0);
    const loadScripts = await longestAppScript(page, t0, tShown);

    // Show and hide the layer: one GPU draw each, whatever the count.
    await quiet(page);
    const tToggle = await page.evaluate(() => performance.now());
    const product = legend(page).getByRole('checkbox', { name: 'Product 1' });
    for (let i = 0; i < 4; i++) {
      await product.focus();
      await page.keyboard.press('Space');
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(300);
    const tToggled = await page.evaluate(() => performance.now());
    const onToggle = await longSince(page, tToggle);
    const toggleScripts = await longestAppScript(page, tToggle, tToggled);
    await expect(product).toBeChecked();

    await quiet(page);
    const tMove = await page.evaluate(() => performance.now());
    const moved = await moveAround(page);
    const tMoved = await page.evaluate(() => performance.now());
    const moveScripts = await longestAppScript(page, tMove, tMoved);
    const sum = (a: number[]) => a.reduce((n, v) => n + v, 0);
    const attachMs = Number(await cellCanvas(page).getAttribute('data-attach-ms'));
    console.log(
      `CPU ×${throttle}, ${count} points: read, uploaded and drawn in ${(tShown - t0).toFixed(0)} ms; handed to the worker in ${attachMs} ms of main-thread time; ` +
        `WebGL context made in the worker in ${await cellCanvas(page).getAttribute('data-context-ms')} ms. ` +
        `Long tasks while reading and uploading: ${JSON.stringify(onLoad.map((l) => Math.round(l.duration)))}, longest app script ${loadScripts.ms} ms; ` +
        `while showing and hiding: ${JSON.stringify(onToggle.map((l) => Math.round(l.duration)))}, longest app script ${toggleScripts.ms} ms; ` +
        `moving: cell drawing p50 ${moved.p50} ms, p95 ${moved.p95} ms, max ${moved.max} ms over ${moved.samples} frames ${JSON.stringify(moved.modes)}, ` +
        `long tasks ${moved.long.length} (${sum(moved.long)} ms), longest app script ${moveScripts.ms} ms; ` +
        `the same moves with no layer: long tasks ${baseline.long.length} (${sum(baseline.long)} ms)`
    );
    // What ran in the long frames while reading and uploading: on a software-rendered machine the
    // compositor reads the GPU canvas back each frame it changes, which is not the layer's script.
    for (const f of loadScripts.frames) console.log(`long animation frame while reading and uploading: ${JSON.stringify(f)}`);
    for (const f of moveScripts.frames.slice(0, 8)) console.log(`long animation frame while moving: ${JSON.stringify(f)}`);
    expect(moved.samples).toBeGreaterThan(20);
    // The whole section in view is drawn from its counts; zoomed in, as dots and then markers.
    expect(Object.keys(moved.modes).sort()).toEqual(['counts', 'dots', 'markers']);
    expect(moved.p95).toBeLessThanOrEqual(8);
    expect(attachMs).toBeLessThan(50);
    expect(onToggle.filter((l) => l.duration >= 100)).toEqual([]);
  });
}
