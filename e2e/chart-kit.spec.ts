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
  { id: 'kit-counts', key: 'counts', file: 'voxels-of-the-brightest-band' },
] as const;

/** What the page draws with all the data, and with one row. */
const many = kitData('many');

/**
 * The volume chart's numbers, worked out apart from the kit: with numpy on
 * the same image (np.median and np.percentile with their defaults, outliers
 * by 1.5 times the interquartile range of log10 of the volume). The page
 * works them out with the kit's `quantile`; these say what it must get.
 * Written as the CSV writes them, to 6 significant digits.
 */
const NUMPY = [
  { label: '100 to 199', n: 22, median: '280', p10: '181.7', p90: '412.53', outliers: 2 },
  { label: '200 to 299', n: 21, median: '141.2', p10: '90.8', p90: '261.1', outliers: 1 },
  { label: '300 to 399', n: 20, median: '91.1', p10: '55.73', p90: '183.42', outliers: 1 },
  { label: '400 to 499', n: 20, median: '70.05', p10: '35.73', p90: '154.57', outliers: 0 },
  { label: '500 or more', n: 11, median: '4.2', p10: '1', p90: '11.9', outliers: 1 },
];
const volumesSummary = (outliers: number) => `Volume of each brightness band on every 7th slice; ${outliers} slices are outliers.`;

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
    // Which rows and columns hold a pixel that is not the corner's colour.
    const rows = new Array<boolean>(bitmap.height).fill(false);
    const cols = new Array<boolean>(bitmap.width).fill(false);
    for (let y = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++) {
        const i = (y * bitmap.width + x) * 4;
        if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) rows[y] = cols[x] = true;
      }
    }
    return { corner: `${data[0]} ${data[1]} ${data[2]}`, alpha: data[3], counts, rows, cols };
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
  await expect(page.getByTestId('chart-frame')).toHaveCount(5);
  expect(await cspViolations(page)).toEqual([]);
});

test('each primitive is a group named by its summary, drawn from plain props', async ({ page }) => {
  await open(page);
  // The measurements are what the image holds: 154 slices, five bands, and a brightest band with gaps.
  expect(many.sliceMap.range).toEqual([0, 153]);
  expect(many.sliceMap.summary).toBe('Where each brightness band lies: 5 bands on slices 1 to 154, 57 gaps in all.');
  const outliers = NUMPY.reduce((n, row) => n + row.outliers, 0);
  expect(outliers).toBe(5);
  for (const name of [many.grid.summary, many.sliceMap.summary, many.share.summary, volumesSummary(outliers), many.counts.summary]) {
    await expect(page.getByRole('group', { name, exact: true })).toBeVisible();
  }
  const counts = plotted('many');
  expect(counts).toEqual({ grid: 25, sliceMap: 726, share: 154, volumes: 94, counts: 84 });
  for (const c of CHARTS) await expect(page.getByTestId(c.id).locator('[data-mark]')).toHaveCount(counts[c.key]);
  // The heat grid prints a value in every cell.
  const texts = await page.getByTestId('kit-grid').locator('[data-cell-text]').allTextContents();
  expect(texts).toHaveLength(counts.grid);
  expect(texts.every((t) => /^(\d\.\d\d|–)$/.test(t))).toBe(true);
  // Each chart says in the accessibility tree how the keyboard moves in it, and where its table is.
  await expect(page.getByRole('group', { name: many.grid.summary, exact: true })).toHaveAccessibleDescription(
    'Arrow keys move between cells. Table view in the menu.'
  );
  await expect(page.getByRole('group', { name: many.sliceMap.summary, exact: true })).toHaveAccessibleDescription(
    'Arrow keys move between cells. Enter goes to the slice. Table view in the menu.'
  );
  await expect(page.getByRole('group', { name: many.counts.summary, exact: true })).toHaveAccessibleDescription(
    'Arrow keys move between dots. Enter selects one. Table view in the menu.'
  );
});

test('the volume chart shows the median, the spread and the outliers numpy gets from the same image', async ({ page }) => {
  await open(page);
  const chart = page.getByTestId('kit-volumes');
  // How many slices each row has, at its end, and one hollow ring for each outlier.
  await expect(chart.getByTestId('dot-count')).toHaveText(NUMPY.map((row) => `${row.n} slices`));
  await expect(chart.locator('[data-kind="ring"]')).toHaveCount(NUMPY.reduce((n, row) => n + row.outliers, 0));
  await expect(chart.getByTestId('dot-median')).toHaveCount(NUMPY.length);
  // The key says what a hollow ring is, with the rule.
  await expect(chart.locator('[data-chart-key] text')).toHaveText([
    'Slice',
    'Outlier (1.5 × IQR of the log volume)',
    'Median',
    '10th to 90th percentile',
  ]);
  // The table has the numbers themselves.
  const frame = chart.getByTestId('chart-frame');
  await choose(page, frame, 'Show as table');
  for (const row of NUMPY) {
    const lines = frame.locator('tbody tr').filter({ has: page.getByRole('cell', { name: row.label, exact: true }) });
    await expect(lines).toHaveCount(row.n);
    await expect(lines.first().getByRole('cell')).toHaveText([row.label, /^Slice \d+$/, /^[\d.]+$/, /^(yes)?$/, row.median, row.p10, row.p90]);
    await expect(lines.filter({ has: page.getByRole('cell', { name: 'yes', exact: true }) })).toHaveCount(row.outliers);
  }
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
    // A long table shows 500 rows at a time.
    await expect(frame.locator('tbody tr')).toHaveCount(Math.min(500, counts[c.key]));
    await expect(frame.getByTestId('chart-table-pages')).toHaveCount(counts[c.key] > 500 ? 1 : 0);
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

  // The slice map has 726 rows: two pages, every row on one of them, slices counted from 1.
  const map = page.getByTestId('kit-slice-map').getByTestId('chart-frame');
  await choose(page, map, 'Show as table');
  const pager = map.getByTestId('chart-table-pages');
  await expect(pager).toContainText('Rows 1 to 500 of 726');
  await expect(pager.getByRole('button', { name: 'Earlier rows' })).toBeDisabled();
  const rowText = () =>
    map.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td'), (td) => td.textContent).join('|')));
  const firstPage = await rowText();
  expect(firstPage[0]).toBe(`100 to 199|${many.sliceMap.rows[0]!.cells[0]!.index + 1}|`);
  await pager.getByRole('button', { name: 'Later rows' }).click();
  await expect(pager).toContainText('Rows 501 to 726 of 726');
  await expect(pager.getByRole('button', { name: 'Later rows' })).toBeDisabled();
  const all = [...firstPage, ...(await rowText())];
  const expected = many.sliceMap.rows.flatMap((row) => row.cells.map((cell) => `${row.label}|${cell.index + 1}|${cell.note ?? ''}`));
  expect(all).toEqual(expected);
});

for (const theme of ['light', 'dark'] as const) {
  test(`Download image (PNG), ${theme}: twice the chart's size with its title, caption and clear space, and no network request`, async ({ page }) => {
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
      // The chart is never scaled: one drawing unit is one pixel.
      expect(shown.width).toBe(shown.box);
      expect(shown.height).toBe(shown.boxHeight);
      const line = await frame.evaluate((el) => ({
        title: Number.parseFloat(getComputedStyle(el.querySelector('h3')!).lineHeight),
        caption: Number.parseFloat(getComputedStyle(el.querySelector(':scope > p')!).lineHeight),
      }));
      const png = await download(page, frame, 'Download image (PNG)');
      expect(png.name).toBe(`${c.file}.png`);
      expect(png.file.length).toBeGreaterThan(1500);
      // 12 px of clear space on every side, the title above the chart and the caption under it, each 8 px from it.
      const size = pngSize(png.file);
      expect(size.width).toBe(Math.round((shown.box + 24) * 2));
      const words = size.height / 2 - shown.boxHeight - 24 - 16;
      const captionLines = (words - line.title) / line.caption;
      expect([1, 2, 3], `${c.id}: one title line and whole caption lines, got ${captionLines}`).toContain(captionLines);
      const image = await pngColours(page, png.file);
      const any = (flags: boolean[], from: number, to: number) => flags.slice(from, to).some(Boolean);
      expect(any(image.rows, 0, 24), `${c.id}: top edge`).toBe(false);
      expect(any(image.rows, size.height - 24, size.height), `${c.id}: bottom edge`).toBe(false);
      expect(any(image.cols, 0, 24), `${c.id}: left edge`).toBe(false);
      expect(any(image.cols, size.width - 24, size.width), `${c.id}: right edge`).toBe(false);
      expect(any(image.rows, 24, 24 + line.title * 2), `${c.id}: title`).toBe(true);
      expect(any(image.rows, size.height - 24 - line.caption * 2, size.height - 24), `${c.id}: caption`).toBe(true);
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
  for (const id of ['kit-grid', 'kit-slice-map', 'kit-volumes', 'kit-counts']) {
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
      // Slices are counted from 1 in what a person reads: index 77 is slice 78.
      expect(lines).toContain(`500 or more,${gap.index + 1},gap`);
      expect(lines).toContain('100 to 199,78,');
      expect(lines).not.toContain('100 to 199,0,');
    }
    if (c.key === 'volumes') {
      // A header with a letter outside ASCII, and two with a comma inside.
      expect(lines[0]).toBe(
        'Brightness,Slice,Volume (mm³),Outlier (1.5 × IQR of the log volume),Median,"10th to 90th percentile, low","10th to 90th percentile, high"'
      );
      const point = many.volumes.rows[0]!.points.find((pt) => pt.id === 's77')!;
      expect(lines).toContain(`100 to 199,Slice 78,${point.value},,280,181.7,412.53`);
      // Every row ends with its band's median and percentiles, as numpy gives them.
      for (const row of NUMPY) {
        const own = lines.filter((l) => l.startsWith(`${row.label},`));
        expect(own, row.label).toHaveLength(row.n);
        expect(own.every((l) => l.endsWith(`,${row.median},${row.p10},${row.p90}`)), row.label).toBe(true);
        expect(own.filter((l) => l.split(',')[3] === 'yes'), row.label).toHaveLength(row.outliers);
      }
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
    counts: many.counts.rows.map((r) => r.points.length),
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

/** Where each mark of a chart is on the page (the centre of a dot, the middle of a cell), with its name and kind. */
const markCentres = (chart: Locator) =>
  chart.locator('[data-mark]').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        mark: Number(el.getAttribute('data-mark')),
        name: el.getAttribute('aria-label')!,
        kind: el.getAttribute('data-kind'),
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
      };
    })
  );
const spot = (m: { x: number; y: number }) => `${m.x.toFixed(2)} ${m.y.toFixed(2)}`;

test('focus and hover show the same tooltip, which is also the mark\'s name; Esc hides it', async ({ page }) => {
  await open(page);
  // A dot that has its place to itself, so the pointer at its centre can only mean that one.
  await page.getByTestId('kit-volumes').scrollIntoViewIfNeeded();
  const dots = await markCentres(page.getByTestId('kit-volumes'));
  const freeDot = dots.filter((d) => dots.filter((o) => spot(o) === spot(d)).length === 1).at(-1)!.mark;
  const picks = [
    { id: 'kit-grid', mark: 9, expected: [many.grid.data.values[1]![4]!.toFixed(2), '200 to 299 · 500 or more'] },
    { id: 'kit-volumes', mark: freeDot, expected: null },
    { id: 'kit-share', mark: 20, expected: [many.share.rows[0]!.cells[20]!.value!.toFixed(2), 'All bands · Slice 21'] },
  ];
  // Esc that the chart does not use goes on to the page.
  await page.evaluate(() => {
    const w = window as unknown as { __escapes: number };
    w.__escapes = 0;
    document.addEventListener('keydown', (e) => e.key === 'Escape' && w.__escapes++);
  });
  const escapes = () => page.evaluate(() => (window as unknown as { __escapes: number }).__escapes);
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

    // The first Esc closes the tooltip and stops there; with no tooltip open, Esc is not the chart's to keep.
    const before = await escapes();
    await page.keyboard.press('Escape');
    await expect(chart.getByTestId('chart-tip')).toHaveCount(0);
    expect(await escapes()).toBe(before);
    await page.keyboard.press('Escape');
    expect(await escapes()).toBe(before + 1);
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

test('dot strip: every dot answers to its own centre, however close the others are', async ({ page }) => {
  await open(page);
  const selected = () => page.evaluate(() => (window as unknown as { __kitSelected: string[] }).__kitSelected);
  for (const id of ['kit-volumes', 'kit-counts']) {
    const chart = page.getByTestId(id);
    await chart.scrollIntoViewIfNeeded();
    // The pointer is read by one target per row, not by the dots: a dot has no hit area to steal a neighbour's pointer with.
    await expect(chart.getByTestId('dot-row-target')).toHaveCount(id === 'kit-volumes' ? 5 : 1);
    await expect(chart.locator('[data-mark] *')).toHaveCount(0);
    const dots = await markCentres(chart);
    expect(dots.length).toBe(plotted('many')[id === 'kit-volumes' ? 'volumes' : 'counts']);
    for (const dot of dots) {
      await page.mouse.move(dot.x, dot.y);
      const [value, label, note] = await tipLines(chart);
      const said = `${label}: ${value}${note ? `, ${note}` : ''}`;
      // The dots that share this exact place; a dot alone at its place must be the one named.
      const here = dots.filter((o) => spot(o) === spot(dot)).map((o) => o.name);
      expect(here, `${id}, mark ${dot.mark}`).toContain(said);
      if (here.length > 1) expect(said, `${id}, mark ${dot.mark}`).toContain(`${here.length - 1} more at this place`);
    }
    await page.mouse.move(2, 2);
  }

  // The brightest band's voxel counts are small whole numbers, so slices tie: the chart says so and counts its dots.
  const counts = page.getByTestId('kit-counts');
  const dots = await markCentres(counts);
  const places = new Set(dots.map(spot));
  expect(places.size).toBeLessThan(dots.length);
  await expect(counts.getByTestId('dot-count')).toHaveText(['84 slices']);
  const note = (await counts.locator('[data-chart-note]').allTextContents()).join(' ');
  const covered = Number(/^(\d+) slices are drawn on top of another\. The table lists every one\.$/.exec(note)?.[1]);
  expect(covered).toBeGreaterThanOrEqual(dots.length - places.size);
  expect(covered).toBeLessThan(dots.length);

  // A click selects the dot under the pointer, and the keyboard goes on from it.
  const points = many.counts.rows[0]!.points;
  const lone = dots.filter((d) => dots.filter((o) => spot(o) === spot(d)).length === 1);
  expect(lone.length).toBeGreaterThan(2);
  for (const dot of [lone[0]!, lone.at(-1)!]) {
    await page.mouse.click(dot.x, dot.y);
    const point = points.find((pt) => dot.name.startsWith(`500 or more · ${pt.label}:`))!;
    expect((await selected()).at(-1)).toBe(`b500:${point.id}`);
    expect(await focusedMark(counts)).toBe(dot.mark);
  }
});

test('an arrow key moves the ring and the Tab stop and leaves every mark as it was', async ({ page }) => {
  await open(page);
  for (const c of CHARTS) {
    const chart = page.getByTestId(c.id);
    await menuButton(chart).focus();
    await page.keyboard.press('Tab');
    expect(await focusedMark(chart)).toBe(0);
    // Everything that changes inside the drawing while the keyboard moves one mark on.
    await chart.locator('svg[data-chart]').evaluate((svg) => {
      const seen: string[] = [];
      (window as unknown as { __changes: string[] }).__changes = seen;
      new MutationObserver((records) => {
        for (const r of records) {
          const el = r.target as Element;
          if (r.type === 'attributes') seen.push(`${el.hasAttribute('data-mark') ? 'mark' : (el.getAttribute('data-testid') ?? el.tagName)} ${r.attributeName}`);
          else for (const n of [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]) seen.push(`${(n as Element).getAttribute?.('data-testid') ?? n.nodeName} ${r.type}`);
        }
      }).observe(svg, { subtree: true, attributes: true, childList: true, characterData: true });
    });
    await page.keyboard.press('ArrowRight');
    expect(await focusedMark(chart)).toBe(1);
    await expect(chart.getByTestId('chart-tip')).toBeVisible();
    const changes = await page.evaluate(() => (window as unknown as { __changes: string[] }).__changes);
    // Two marks swap their place in the Tab order; the rest is the focus ring. No mark is drawn again.
    expect(changes.filter((ch) => ch.startsWith('mark ')), c.id).toEqual(['mark tabindex', 'mark tabindex']);
    expect(changes.filter((ch) => !ch.startsWith('mark ') && !ch.startsWith('chart-focus-ring ')), c.id).toEqual([]);
    await expect(chart.locator('[data-mark][tabindex="0"]')).toHaveCount(1);
  }
});

test('slice strip: a gap cell says so, and Enter or a click asks for that slice', async ({ page }) => {
  await open(page);
  const strip = page.getByTestId('kit-slice-map');
  const selected = () => page.evaluate(() => (window as unknown as { __kitSelected: string[] }).__kitSelected);
  await expect(strip.getByTestId('slice-playhead')).toBeVisible();
  await expect(strip.getByTestId('slice-playhead')).toHaveText(String(many.sliceMap.current + 1));

  // From the measurements: the brightest band's first gap, the cell above it, a cell with few voxels, a slice outside the band.
  const rows = many.sliceMap.rows;
  const [above, brightest] = [rows[3]!, rows[4]!];
  const gapAt = brightest.cells.findIndex((c) => c.note === 'gap');
  const gap = brightest.cells[gapAt]!;
  const few = brightest.cells.find((c) => c.mark === 'hatch')!;
  const outside = brightest.cells[0]!.index - 1;
  // What a person reads counts slices from 1; what the page is asked to go to is the index, from 0.
  const tipOf = (row: typeof brightest, cell: { index: number; note?: string }) => [`Slice ${cell.index + 1}`, row.label, ...(cell.note ? [cell.note] : [])];
  expect(outside).toBeGreaterThanOrEqual(0);

  await strip.locator('[data-mark="0"]').focus();
  expect(await tipLines(strip)).toEqual(tipOf(rows[0]!, rows[0]!.cells[0]!));
  const gapMark = strip.locator(`[data-mark="${rows.slice(0, 4).reduce((n, r) => n + r.cells.length, 0) + gapAt}"]`);
  await gapMark.focus();
  expect(await tipLines(strip)).toEqual([`Slice ${gap.index + 1}`, '500 or more', 'gap']);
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
  // Ticks stand on round slice numbers as printed, and each is over its own slice: "50" over index 49.
  const ticks = await strip.getByTestId('slice-tick').evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent!, x: el.closest('svg')!.getBoundingClientRect().x + Number(el.querySelector('line')!.getAttribute('x1')) }))
  );
  expect(ticks.map((t) => t.text)).toEqual(['50', '100', '150']);
  for (const t of ticks) expect(t.x, `tick ${t.text}`).toBeCloseTo(xOf(Number(t.text) - 1), 0);
  // The playhead is over the slice on screen, and the key under the strip names each shape.
  const playhead = await strip
    .getByTestId('slice-playhead')
    .locator('line')
    .evaluate((el) => el.closest('svg')!.getBoundingClientRect().x + Number(el.getAttribute('x1')));
  expect(playhead).toBeCloseTo(xOf(many.sliceMap.current), 0);
  await expect(strip.locator('[data-chart-key] text')).toHaveText(['10 voxels or more', 'None there', 'Under 10 voxels']);
  await page.mouse.move(xOf(few.index), row.y + row.height / 2);
  expect(await tipLines(strip)).toEqual([`Slice ${few.index + 1}`, '500 or more', 'under 10 voxels']);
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
  const lines = [
    { summary: empty.grid.summary, empty: empty.grid.empty },
    { summary: empty.sliceMap.summary, empty: empty.sliceMap.empty },
    { summary: empty.share.summary, empty: empty.share.empty },
    { summary: volumesSummary(0), empty: empty.volumes.empty },
    { summary: empty.counts.summary, empty: empty.counts.empty },
  ];
  for (const chart of lines) await expect(page.getByRole('group', { name: chart.summary, exact: true })).toHaveText(chart.empty);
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

for (const width of [320, 360, 760]) {
  test(`at ${width} px the charts are laid out again, not scaled: text stays 11 px or more and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    for (const c of CHARTS) {
      const frame = page.getByTestId(c.id).getByTestId('chart-frame');
      const fit = await frame.evaluate((el) => {
        const svg = el.querySelector<SVGSVGElement>('svg[data-chart]')!;
        const box = svg.getBoundingClientRect();
        const texts = Array.from(svg.querySelectorAll('text'));
        return {
          frame: el.clientWidth,
          scroll: el.scrollWidth,
          svg: box.width,
          drawn: svg.viewBox.baseVal.width,
          // The size each piece of text has on screen: its font size times the drawing's scale.
          sizes: texts.map((t) => (Number.parseFloat(getComputedStyle(t).fontSize) * box.width) / svg.viewBox.baseVal.width),
          // Text that runs outside the drawing would be cut off.
          cut: texts.filter((t) => {
            const r = t.getBoundingClientRect();
            return r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5);
          }).map((t) => t.textContent),
        };
      });
      expect(fit.svg, c.id).toBe(fit.drawn);
      expect(fit.sizes.length, c.id).toBeGreaterThan(3);
      expect(Math.min(...fit.sizes), c.id).toBeGreaterThanOrEqual(11);
      expect(fit.cut, c.id).toEqual([]);
      expect(fit.scroll, c.id).toBeLessThanOrEqual(fit.frame);
      expect(fit.svg, c.id).toBeLessThanOrEqual(fit.frame);
    }
    // The heat grid still prints its values.
    const cells = page.getByTestId('kit-grid').locator('[data-cell-text]');
    await expect(cells).toHaveCount(25);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}

test('slice map at 360 px: slices share columns, and every gap in the real image still shows', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await open(page);
  const strip = page.getByTestId('kit-slice-map');
  const note = (await strip.locator('[data-chart-note]').allTextContents()).join(' ');
  const per = Number(/^1 column = (\d+) slices; a column shows any slice in it that is not solid\.$/.exec(note)?.[1]);
  expect(per).toBeGreaterThan(1);
  const columns = await strip.locator('[data-mark]').evaluateAll((els) =>
    els.map((el) => ({ name: el.getAttribute('aria-label')!, kind: el.getAttribute('data-kind'), width: el.getBoundingClientRect().width }))
  );
  // Fewer marks than slices, and each at least 4 px wide.
  expect(columns.length).toBeLessThan(plotted('many').sliceMap / 2);
  expect(Math.min(...columns.map((col) => col.width))).toBeGreaterThanOrEqual(4);
  // From the measurements: what each column must show. A gap wins over a thin slice, which wins over a full one.
  const worst = { outline: 2, hatch: 1, solid: 0 } as const;
  let seen = 0;
  let hollow = 0;
  for (const row of many.sliceMap.rows) {
    const own = columns.filter((col) => col.name.startsWith(`${row.label}: Slice `));
    expect(own.length, row.label).toBeGreaterThan(0);
    for (const col of own) {
      const [, from, to] = /: Slice (\d+)(?: to (\d+))?/.exec(col.name)!;
      const cells = row.cells.filter((cell) => cell.index + 1 >= Number(from) && cell.index + 1 <= Number(to ?? from));
      expect(cells.length, col.name).toBeGreaterThan(0);
      const kind = cells.map((cell) => cell.mark ?? 'solid').sort((a, b) => worst[b] - worst[a])[0]!;
      expect(col.kind, col.name).toBe(kind);
      seen += cells.length;
      if (kind === 'outline') hollow++;
    }
    // No gap of this band is lost: each lies in a column that is drawn hollow.
    for (const gap of row.cells.filter((cell) => cell.mark === 'outline')) {
      const col = own.find((o) => {
        const [, from, to] = /: Slice (\d+)(?: to (\d+))?/.exec(o.name)!;
        return gap.index + 1 >= Number(from) && gap.index + 1 <= Number(to ?? from);
      });
      expect(col?.kind, `${row.label}, slice ${gap.index + 1}`).toBe('outline');
    }
  }
  expect(seen).toBe(plotted('many').sliceMap);
  expect(hollow).toBeGreaterThan(0);
  // A column's tooltip says on how many of its slices the note holds.
  const gapColumn = columns.findIndex((col) => col.kind === 'outline');
  await strip.locator(`[data-mark="${gapColumn}"]`).focus();
  expect((await tipLines(strip)).at(-1)).toMatch(/^gap on \d of \d/);
});

test('a panel too narrow for a chart: the chart scrolls in its own box and the page does not', async ({ page }) => {
  await page.setViewportSize({ width: 240, height: 900 });
  await open(page);
  for (const c of CHARTS) {
    const chart = page.getByTestId(c.id);
    const fit = await chart.evaluate((el) => {
      const strip = el.querySelector('[data-chart-scroll]')!;
      const svg = el.querySelector<SVGSVGElement>('svg[data-chart]')!;
      return {
        room: strip.clientWidth,
        inside: strip.scrollWidth,
        svg: svg.getBoundingClientRect().width,
        drawn: svg.viewBox.baseVal.width,
        sizes: Array.from(svg.querySelectorAll('text'), (t) => Number.parseFloat(getComputedStyle(t).fontSize)),
        frame: el.clientWidth,
        frameScroll: el.scrollWidth,
      };
    });
    // Still not scaled, and wider than its box: the box scrolls.
    expect(fit.svg, c.id).toBe(fit.drawn);
    expect(Math.min(...fit.sizes), c.id).toBeGreaterThanOrEqual(11);
    expect(fit.inside, c.id).toBeGreaterThan(fit.room);
    expect(fit.frameScroll, c.id).toBeLessThanOrEqual(fit.frame);
  }
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The keyboard brings a mark at the far end into view, and its tooltip stays inside the box.
  const grid = page.getByTestId('kit-grid');
  await grid.locator('[data-mark="4"]').focus();
  await expect(grid.getByTestId('chart-tip')).toBeVisible();
  const seen = await grid.evaluate((el) => {
    const strip = el.querySelector('[data-chart-scroll]')!.getBoundingClientRect();
    const mark = el.querySelector('[data-mark="4"]')!.getBoundingClientRect();
    return mark.left >= strip.left - 1 && mark.right <= strip.right + 1;
  });
  expect(seen).toBe(true);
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
  const grid = page.getByTestId('kit-grid');
  const cell = grid.locator('[data-mark="1"]');
  const paint = await cell.evaluate((el) => ({
    fill: getComputedStyle(el.querySelector('rect')!).fill,
    stroke: getComputedStyle(el.querySelector('rect')!).stroke,
    text: getComputedStyle(el.querySelector('text')!).fill,
  }));
  expect(paint).toEqual({ fill: system.canvas, stroke: system.text, text: system.text });
  // The scale under the grid keeps its numbers; its colour swatches would all be one colour, so they are hidden.
  const scale = grid.locator('[data-chart-key]');
  expect(await scale.locator('rect').count()).toBeGreaterThan(0);
  for (const swatch of await scale.locator('rect').all()) await expect(swatch).toBeHidden();
  expect(await scale.locator('text').count()).toBeGreaterThan(1);
  for (const label of await scale.locator('text').all()) await expect(label).toBeVisible();
  // Strip cells and dots are drawn in the text colour: shape, not hue, carries the meaning, and the key names the shapes.
  const solid = page.getByTestId('kit-slice-map').locator('[data-kind="solid"] rect').first();
  expect(await solid.evaluate((el) => getComputedStyle(el).fill)).toBe(system.text);
  await expect(page.getByTestId('kit-slice-map').locator('[data-chart-key] text')).toHaveText(['10 voxels or more', 'None there', 'Under 10 voxels']);
  const dot = page.getByTestId('kit-volumes').locator('circle[data-kind="dot"]').first();
  expect(await dot.evaluate((el) => getComputedStyle(el).fill)).toBe(system.text);
  const ring = page.getByTestId('kit-volumes').locator('circle[data-kind="ring"]').first();
  expect(await ring.evaluate((el) => ({ fill: getComputedStyle(el).fill, stroke: getComputedStyle(el).stroke }))).toEqual({
    fill: system.canvas,
    stroke: system.text,
  });
});
