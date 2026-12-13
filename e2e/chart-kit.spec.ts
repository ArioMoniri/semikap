import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { appCsp, buildChartKitPage, openChartKitPage } from './fixtures/chart-kit';
import { kitData, plotted } from './fixtures/chart-kit/data';

/**
 * Chart kit (#126): HeatGrid, SliceStrip and DotStrip inside ChartFrames, on
 * a test page that is built here and is not part of the app (see
 * e2e/fixtures/chart-kit.ts). The page carries the app's own
 * Content-Security-Policy.
 *
 * The charts show a real image: every number is measured from the example CT
 * that comes with the app (examples/CT_AVM.nii.gz), by
 * e2e/fixtures/chart-kit/data.ts. The kit is not on any screen of the app
 * yet, so there is no screen to open the image in; the spec reads the same
 * measurements to know what each chart must show.
 */

const CHARTS = [
  { id: 'kit-grid', key: 'grid', file: 'slices-in-common' },
  { id: 'kit-slice-map', key: 'sliceMap', file: 'slice-map' },
  { id: 'kit-share', key: 'share', file: 'brightest-share-by-slice' },
  { id: 'kit-volumes', key: 'volumes', file: 'volume-by-band' },
] as const;

/** What the page draws with all the data, and with one row. */
const many = kitData('many');

let dir = '';

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = join(test.info().project.outputDir, 'chart-kit-page');
  await buildChartKitPage(dir);
});

/** Open the page and record everything that could show the policy or the network was touched. */
async function open(page: Page, query: Parameters<typeof openChartKitPage>[2] = {}) {
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await openChartKitPage(page, dir, query);
}
const cspViolations = (page: Page) => page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);

const menuButton = (frame: Locator) => frame.getByRole('button', { name: /^More for / });
async function choose(page: Page, frame: Locator, item: string) {
  await menuButton(frame).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Width and height in the IHDR chunk of a PNG file. */
function pngSize(file: Buffer): { width: number; height: number } {
  expect([...file.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(file.subarray(12, 16).toString('latin1')).toBe('IHDR');
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

/** Decode a PNG in the page: its corner pixel and how many pixels have each colour. */
function pngColours(page: Page, file: Buffer) {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const counts: Record<string, number> = {};
    for (let i = 0; i < data.length; i += 4) {
      const key = `${data[i]} ${data[i + 1]} ${data[i + 2]}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return { corner: `${data[0]} ${data[1]} ${data[2]}`, alpha: data[3], counts };
  }, file.toString('base64'));
}

async function download(page: Page, frame: Locator, item: string) {
  const [dl] = await Promise.all([page.waitForEvent('download'), choose(page, frame, item)]);
  return { name: dl.suggestedFilename(), file: readFileSync(await dl.path()) };
}

test('the test page is not part of the app, and carries the app policy', async ({ page }) => {
  await open(page);
  // Nothing of the page is in the build the app is served from.
  const built = readdirSync('dist/assets').filter((f) => f.endsWith('.js'));
  expect(built.length).toBeGreaterThan(0);
  for (const f of built) expect(readFileSync(join('dist/assets', f), 'utf8'), f).not.toContain('kit-slice-map');
  expect(readdirSync('dist')).not.toContain('__chart-kit__');
  // The policy on the page is the one in the app's index.html, word for word.
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toBe(appCsp());
  expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval'");
  await expect(page.getByTestId('chart-frame')).toHaveCount(4);
  expect(await cspViolations(page)).toEqual([]);
});

test('each primitive is a group named by its summary, drawn from plain props', async ({ page }) => {
  await open(page);
  // The measurements are what the image holds: 154 slices, five bands, and a brightest band with gaps.
  expect(many.sliceMap.range).toEqual([0, 153]);
  expect(many.sliceMap.summary).toBe('Where each brightness band lies: 5 bands on slices 0 to 153, 57 gaps in all.');
  for (const name of [many.grid.summary, many.sliceMap.summary, many.share.summary, many.volumes.summary]) {
    await expect(page.getByRole('group', { name, exact: true })).toBeVisible();
  }
  const counts = plotted('many');
  expect(counts).toEqual({ grid: 25, sliceMap: 726, share: 154, volumes: 94 });
  for (const c of CHARTS) await expect(page.getByTestId(c.id).locator('[data-mark]')).toHaveCount(counts[c.key]);
  // The heat grid prints a value in every cell.
  const texts = await page.getByTestId('kit-grid').locator('[data-cell-text]').allTextContents();
  expect(texts).toHaveLength(counts.grid);
  expect(texts.every((t) => /^(\d\.\d\d|–)$/.test(t))).toBe(true);
});

test('Show as table lists every plotted value, and Show as chart brings the chart back', async ({ page }) => {
  await open(page);
  const counts = plotted('many');
  for (const c of CHARTS) {
    const frame = page.getByTestId(c.id).getByTestId('chart-frame');
    await menuButton(frame).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Show as table', 'Download image (PNG)', 'Download data (CSV)']);
    await page.getByRole('menuitem', { name: 'Show as table' }).click();
    await expect(frame).toHaveAttribute('data-view', 'table');
    await expect(frame.locator('tbody tr')).toHaveCount(counts[c.key]);
    await expect(frame.locator('svg[data-chart]')).toBeHidden();
    // Focus is back on the menu button, which now offers the chart.
    await expect(menuButton(frame)).toBeFocused();
    await menuButton(frame).click();
    await expect(page.getByRole('menuitem').first()).toHaveText('Show as chart');
    await page.getByRole('menuitem', { name: 'Show as chart' }).click();
    await expect(frame.locator('svg[data-chart]')).toBeVisible();
    await expect(frame.locator('table')).toHaveCount(0);
  }
  // The table has the values themselves, not only the right number of rows.
  const grid = page.getByTestId('kit-grid').getByTestId('chart-frame');
  const printed = (await grid.locator('[data-cell-text]').allTextContents()).map((t) => (t === '–' ? '–' : String(Number(t))));
  await choose(page, grid, 'Show as table');
  await expect(grid.getByRole('columnheader')).toHaveText(['Brightness', 'Other brightness', 'Share of slices in common']);
  expect(await grid.locator('tbody tr td:last-child').allTextContents()).toEqual(printed);
});

for (const theme of ['light', 'dark'] as const) {
  test(`Download image (PNG), ${theme}: a PNG at twice the chart's size, with the theme's colours and no network request`, async ({ page }) => {
    await open(page, { theme });
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));

    for (const c of CHARTS) {
      const frame = page.getByTestId(c.id).getByTestId('chart-frame');
      const svg = frame.locator('svg[data-chart]');
      const shown = await svg.evaluate((el: SVGSVGElement) => {
        const r = el.getBoundingClientRect();
        return { width: r.width, height: r.height, box: el.viewBox.baseVal.width, boxHeight: el.viewBox.baseVal.height };
      });
      // At this window size the chart is at its natural size: one drawing unit is one pixel.
      expect(shown.width).toBeCloseTo(shown.box, 0);
      const png = await download(page, frame, 'Download image (PNG)');
      expect(png.name).toBe(`${c.file}.png`);
      expect(png.file.length).toBeGreaterThan(1500);
      expect(pngSize(png.file)).toEqual({ width: Math.round(shown.width * 2), height: Math.round(shown.height * 2) });
      expect(pngSize(png.file)).toEqual({ width: Math.round(shown.box * 2), height: Math.round(shown.boxHeight * 2) });
      await expect(frame.getByRole('alert')).toHaveCount(0);
    }

    // The heat grid's image: the panel behind it, the ramp's top step and the text on it.
    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return Object.fromEntries(['--bg-panel', '--ramp-5', '--ramp-ink-5', '--ramp-3'].map((t) => [t, style.getPropertyValue(t).trim()]));
    });
    const grid = page.getByTestId('kit-grid').getByTestId('chart-frame');
    const first = await download(page, grid, 'Download image (PNG)');
    const image = await pngColours(page, first.file);
    expect(image.alpha).toBe(255);
    expect(image.corner).toBe(tokens['--bg-panel']);
    expect(image.counts[tokens['--ramp-5']!] ?? 0).toBeGreaterThan(2000);
    expect(image.counts[tokens['--ramp-3']!] ?? 0).toBeGreaterThan(2000);
    expect(image.counts[tokens['--ramp-ink-5']!] ?? 0).toBeGreaterThan(20);
    // Anti-aliased text and five ramp steps: many more colours than a blank or flat image has.
    expect(Object.keys(image.counts).length).toBeGreaterThan(40);

    // The same image while the table is showing.
    await choose(page, grid, 'Show as table');
    const fromTable = await download(page, grid, 'Download image (PNG)');
    expect(pngSize(fromTable.file)).toEqual(pngSize(first.file));
    expect((await pngColours(page, fromTable.file)).counts).toEqual(image.counts);

    // Nothing was fetched: the only addresses seen are the files the page made itself.
    expect(requests.filter((u) => !u.startsWith('blob:'))).toEqual([]);
    expect(await cspViolations(page)).toEqual([]);
  });
}

test('the image leaves out the focus ring and the hover outline', async ({ page }) => {
  await open(page, { theme: 'light' });
  // The menu takes focus off the chart, so the page makes this image itself, with the menu's own function.
  const image = async (id: string) => {
    const b64 = await page.evaluate((t) => (window as unknown as { __kitPng(t: string): Promise<string> }).__kitPng(t), id);
    return pngColours(page, Buffer.from(b64, 'base64'));
  };
  for (const id of ['kit-grid', 'kit-slice-map', 'kit-volumes']) {
    const chart = page.getByTestId(id);
    const plain = await image(id);
    await menuButton(chart).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    await expect(chart.getByTestId('chart-focus-ring')).toBeVisible();
    await expect(chart.getByTestId('chart-tip')).toBeVisible();
    expect((await image(id)).counts, `${id}, focused`).toEqual(plain.counts);
    const box = (await chart.locator('[data-mark="3"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(chart.getByTestId('chart-hover-ring')).toBeVisible();
    expect((await image(id)).counts, `${id}, hovered`).toEqual(plain.counts);
    await page.mouse.move(2, 2);
  }
});

test('Download data (CSV): a byte-order mark, every value, and a non-ASCII label intact', async ({ page }) => {
  await open(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const counts = plotted('many');
  for (const c of CHARTS) {
    const csv = await download(page, page.getByTestId(c.id).getByTestId('chart-frame'), 'Download data (CSV)');
    expect(csv.name).toBe(`${c.file}.csv`);
    expect([...csv.file.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = csv.file.subarray(3).toString('utf8').trimEnd().split('\r\n');
    expect(lines).toHaveLength(counts[c.key] + 1);
    if (c.key === 'sliceMap') {
      const brightest = many.sliceMap.rows[4]!;
      const gap = brightest.cells.find((cell) => cell.note === 'gap')!;
      expect(lines[0]).toBe('Brightness,Slice,Note');
      expect(lines.filter((l) => l.startsWith('500 or more,'))).toHaveLength(brightest.cells.length);
      expect(lines).toContain(`500 or more,${gap.index},gap`);
      expect(lines).toContain('100 to 199,77,');
    }
    if (c.key === 'volumes') {
      // A header with a letter outside ASCII, and two with a comma inside.
      expect(lines[0]).toBe('Brightness,Slice,Volume (mm³),Outlier,Median,"10th to 90th percentile, low","10th to 90th percentile, high"');
      const first = many.volumes.rows[0]!;
      const point = first.points.find((pt) => pt.id === 's77')!;
      expect(lines).toContain(`100 to 199,Slice 77,${point.value},,${first.median},${first.spread![0]},${first.spread![1]}`);
    }
  }
  expect(requests.filter((u) => !u.startsWith('blob:'))).toEqual([]);
});

/** The mark that has keyboard focus inside a chart, as its data-mark number (-1: none). */
const focusedMark = (chart: Locator) =>
  chart.evaluate((el) => {
    const a = document.activeElement;
    return a && el.contains(a) && a.hasAttribute('data-mark') ? Number(a.getAttribute('data-mark')) : -1;
  });

const tipLines = async (chart: Locator) => (await chart.getByTestId('chart-tip').innerText()).split('\n');

test('every cell and point is reachable with the keyboard, one Tab stop per chart', async ({ page }) => {
  await open(page);
  // Every mark that takes keyboard focus, in order, as "chart:mark".
  await page.evaluate(() => {
    const trail: string[] = [];
    (window as unknown as { __trail: string[] }).__trail = trail;
    document.addEventListener('focusin', (e) => {
      const mark = (e.target as Element).closest('[data-mark]');
      if (mark) trail.push(`${mark.closest('[data-testid^="kit-"]')!.getAttribute('data-testid')}:${mark.getAttribute('data-mark')}`);
    });
  });
  // How many marks each row of each chart has, from the measurements.
  const rowSizes = {
    grid: many.grid.data.rows.map(() => many.grid.data.columns.length),
    sliceMap: many.sliceMap.rows.map((r) => r.cells.length),
    share: many.share.rows.map((r) => r.cells.length),
    volumes: many.volumes.rows.map((r) => r.points.length),
  };
  for (const c of CHARTS) {
    const chart = page.getByTestId(c.id);
    const total = await chart.locator('[data-mark]').count();
    // One Tab from the chart's menu button lands on a mark.
    await menuButton(chart).focus();
    await page.keyboard.press('Tab');
    expect(await focusedMark(chart), c.id).toBe(0);
    await expect(chart.getByTestId('chart-focus-ring')).toBeVisible();
    await expect(chart.getByTestId('chart-tip')).toBeVisible();

    // Walk every row from its first mark to its last with Right, then step down a row.
    const sizes = rowSizes[c.key];
    for (const [r, size] of sizes.entries()) {
      await page.keyboard.press('Home');
      for (let i = 1; i < size; i++) await page.keyboard.press('ArrowRight');
      // At the end of a row Right stays put.
      const end = await focusedMark(chart);
      await page.keyboard.press('ArrowRight');
      expect(await focusedMark(chart), `${c.id}, end of row ${r}`).toBe(end);
      await page.keyboard.press('ArrowDown');
      if (r === sizes.length - 1) expect(await focusedMark(chart), `${c.id}, last row`).toBe(end);
    }
    const seen = await page.evaluate((id) => {
      const trail = (window as unknown as { __trail: string[] }).__trail;
      return [...new Set(trail.filter((t) => t.startsWith(`${id}:`)))].length;
    }, c.id);
    expect(total, c.id).toBe(sizes.reduce((n, size) => n + size, 0));
    expect(seen, c.id).toBe(total);

    // The chart remembers where the keyboard was, and Tab moves on to the next control.
    const last = await focusedMark(chart);
    await page.keyboard.press('Shift+Tab');
    expect(await focusedMark(chart)).toBe(-1);
    await page.keyboard.press('Tab');
    expect(await focusedMark(chart)).toBe(last);
    await page.keyboard.press('Tab');
    expect(await focusedMark(chart)).toBe(-1);
  }
  // Corners of the grid.
  const grid = page.getByTestId('kit-grid');
  await grid.locator('[data-mark="14"]').focus();
  await page.keyboard.press('Control+End');
  expect(await focusedMark(grid)).toBe(24);
  await page.keyboard.press('Control+Home');
  expect(await focusedMark(grid)).toBe(0);
});

test('focus and hover show the same tooltip, which is also the mark\'s name; Esc hides it', async ({ page }) => {
  await open(page);
  // A dot that no other dot covers, so the pointer can only mean that one.
  await page.getByTestId('kit-volumes').scrollIntoViewIfNeeded();
  const freeDot = await page.getByTestId('kit-volumes').evaluate((el) => {
    const marks = Array.from(el.querySelectorAll('[data-mark]'));
    const free = marks.filter((m) => {
      const r = m.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-mark]') === m;
    });
    return Number(free.at(-1)!.getAttribute('data-mark'));
  });
  const picks = [
    { id: 'kit-grid', mark: 9, expected: [many.grid.data.values[1]![4]!.toFixed(2), '200 to 299 · 500 or more'] },
    { id: 'kit-volumes', mark: freeDot, expected: null },
    { id: 'kit-share', mark: 20, expected: [many.share.rows[0]!.cells[20]!.value!.toFixed(2), 'All bands · Slice 20'] },
  ];
  for (const pick of picks) {
    const chart = page.getByTestId(pick.id);
    const mark = chart.locator(`[data-mark="${pick.mark}"]`);
    await mark.scrollIntoViewIfNeeded();
    await mark.focus();
    const onFocus = await tipLines(chart);
    if (pick.expected) expect(onFocus).toEqual(pick.expected);
    // The accessible name is the tooltip on one line: "label: value, note".
    const [value, label, note] = onFocus;
    expect(await mark.getAttribute('aria-label')).toBe(`${label}: ${value}${note ? `, ${note}` : ''}`);

    await page.keyboard.press('Escape');
    await expect(chart.getByTestId('chart-tip')).toHaveCount(0);
    // Take focus off the chart, so what shows next is from the pointer alone.
    await chart.getByRole('heading').click();
    await expect(chart.getByTestId('chart-tip')).toHaveCount(0);
    expect(await focusedMark(chart)).toBe(-1);

    await mark.scrollIntoViewIfNeeded();
    const box = (await mark.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(chart.getByTestId('chart-tip')).toBeVisible();
    expect(await tipLines(chart)).toEqual(onFocus);
    await expect(chart.getByTestId('chart-hover-ring')).toBeVisible();
    await page.mouse.move(2, 2);
    await expect(chart.getByTestId('chart-tip')).toHaveCount(0);
  }
});

test('slice strip: a gap cell says so, and Enter or a click asks for that slice', async ({ page }) => {
  await open(page);
  const strip = page.getByTestId('kit-slice-map');
  const selected = () => page.evaluate(() => (window as unknown as { __kitSelected: string[] }).__kitSelected);
  await expect(strip.getByTestId('slice-playhead')).toBeVisible();

  // From the measurements: the brightest band's first gap, the cell above it, a cell with few voxels, a slice outside the band.
  const rows = many.sliceMap.rows;
  const [above, brightest] = [rows[3]!, rows[4]!];
  const gapAt = brightest.cells.findIndex((c) => c.note === 'gap');
  const gap = brightest.cells[gapAt]!;
  const few = brightest.cells.find((c) => c.mark === 'hatch')!;
  const outside = brightest.cells[0]!.index - 1;
  const tipOf = (row: typeof brightest, cell: { index: number; note?: string }) => [`Slice ${cell.index}`, row.label, ...(cell.note ? [cell.note] : [])];
  expect(outside).toBeGreaterThanOrEqual(0);

  await strip.locator('[data-mark="0"]').focus();
  expect(await tipLines(strip)).toEqual(tipOf(rows[0]!, rows[0]!.cells[0]!));
  const gapMark = strip.locator(`[data-mark="${rows.slice(0, 4).reduce((n, r) => n + r.cells.length, 0) + gapAt}"]`);
  await gapMark.focus();
  expect(await tipLines(strip)).toEqual([`Slice ${gap.index}`, '500 or more', 'gap']);
  await expect(gapMark).toHaveAttribute('data-kind', 'outline');
  await expect(gapMark).toHaveAttribute('role', 'button');
  await page.keyboard.press('Enter');
  expect(await selected()).toEqual([`b500:${gap.index}`]);
  await page.keyboard.press('ArrowUp');
  expect(await tipLines(strip)).toEqual(tipOf(above, above.cells.find((c) => c.index === gap.index)!));
  await page.keyboard.press(' ');
  expect(await selected()).toEqual([`b500:${gap.index}`, `b400:${gap.index}`]);

  // The pointer only has to be over the slice in the row: hovering shows the same tooltip, a click asks for the slice.
  const targets = strip.getByTestId('slice-row-target');
  await expect(targets).toHaveCount(5);
  const row = (await targets.nth(4).boundingBox())!;
  const xOf = (slice: number) => row.x + ((slice + 0.5) / 154) * row.width;
  await page.mouse.move(xOf(few.index), row.y + row.height / 2);
  expect(await tipLines(strip)).toEqual([`Slice ${few.index}`, '500 or more', 'under 10 voxels']);
  await page.mouse.click(xOf(few.index), row.y + row.height / 2);
  expect((await selected()).at(-1)).toBe(`b500:${few.index}`);
  await expect(strip.locator('[data-kind="hatch"]:focus')).toHaveCount(1);
  // A slice where the band has no cell can be asked for too; it has no tooltip.
  await page.mouse.click(xOf(outside), row.y + row.height / 2);
  expect((await selected()).at(-1)).toBe(`b500:${outside}`);
  await expect(strip.getByTestId('chart-tip')).toHaveCount(0);
});

test('empty and one-row states: a plain line and no menu when there is nothing to show', async ({ page }) => {
  await open(page, { state: 'empty' });
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.locator('svg[data-chart]')).toHaveCount(0);
  // Each chart is one plain line that says what to do, still named by its summary.
  const empty = kitData('empty');
  for (const chart of [empty.grid, empty.sliceMap, empty.share, empty.volumes]) {
    await expect(page.getByRole('group', { name: chart.summary, exact: true })).toHaveText(chart.empty);
  }
  await expect(page.getByText('Open an image to see where each brightness band lies.')).toBeVisible();

  await open(page, { state: 'one' });
  const counts = plotted('one');
  for (const c of CHARTS) {
    const frame = page.getByTestId(c.id).getByTestId('chart-frame');
    await expect(frame.locator('[data-mark]')).toHaveCount(counts[c.key]);
    await choose(page, frame, 'Show as table');
    await expect(frame.locator('tbody tr')).toHaveCount(counts[c.key]);
  }
});

test('a narrow panel shrinks the charts instead of scrolling sideways', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await open(page);
  for (const c of CHARTS) {
    const frame = page.getByTestId(c.id).getByTestId('chart-frame');
    const fit = await frame.evaluate((el) => {
      const svg = el.querySelector('svg[data-chart]')!;
      return { frame: el.clientWidth, scroll: el.scrollWidth, svg: svg.getBoundingClientRect().width };
    });
    expect(fit.scroll, c.id).toBeLessThanOrEqual(fit.frame);
    expect(fit.svg, c.id).toBeLessThanOrEqual(fit.frame);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('forced colours: cells become outlined boxes with readable numbers', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  const system = await page.evaluate(() => {
    const probe = document.createElement('span');
    document.body.append(probe);
    const read = (c: string) => {
      probe.style.color = c;
      return getComputedStyle(probe).color;
    };
    const out = { canvas: read('Canvas'), text: read('CanvasText') };
    probe.remove();
    return out;
  });
  expect(system.canvas).not.toBe(system.text);
  const cell = page.getByTestId('kit-grid').locator('[data-mark="1"]');
  const paint = await cell.evaluate((el) => ({
    fill: getComputedStyle(el.querySelector('rect')!).fill,
    stroke: getComputedStyle(el.querySelector('rect')!).stroke,
    text: getComputedStyle(el.querySelector('text')!).fill,
  }));
  expect(paint).toEqual({ fill: system.canvas, stroke: system.text, text: system.text });
  // Strip cells and dots are drawn in the text colour: shape, not hue, carries the meaning.
  const solid = page.getByTestId('kit-slice-map').locator('[data-kind="solid"] rect').first();
  expect(await solid.evaluate((el) => getComputedStyle(el).fill)).toBe(system.text);
  const dot = page.getByTestId('kit-volumes').locator('[data-kind="dot"] circle:not([data-export])').first();
  expect(await dot.evaluate((el) => getComputedStyle(el).fill)).toBe(system.text);
});
