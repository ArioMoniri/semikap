import { readFileSync } from 'node:fs';
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';

/**
 * DICOM whole-slide images in the slide view, end to end, on real slides
 * from IDC cut to a few tiles with their frames copied byte for byte
 * (tests/fixtures/pathology/dicom-wsi, scripts/build_dicom_wsi_fixture.py):
 *   - a GTEx H&E slide (CC BY 4.0), JPEG baseline, two levels, one file each,
 *     0.4942 µm/px in its header;
 *   - the CPTAC-COAD level the app's example is cut from (CC BY 4.0), JPEG
 *     2000 with 4:2:2 YCbCr codestreams, 4.0016 µm/px.
 * Their headers hold test markers in place of the patient's name and ID, the
 * accession number and the slide's barcode; none may appear on screen, in the
 * console or in storage.
 *
 * Checked: the two files open as one slide with two levels; the µm/px is the
 * header's; at 1:1 a full-resolution tile is drawn as sharp as Pillow decodes
 * it, with its colours; a product overlay lands on its level-0 pixels; the
 * ruler reads the header's µm/px; a model runs on the JPEG 2000 slide in the
 * inference worker.
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology/dicom-wsi';
const SENTINEL = /SENTINEL/;
interface Fixture {
  file: string;
  tiles: [number, number];
  tile: [number, number];
  inset: number;
  tile_inner: { mean_rgb: [number, number, number]; mean_abs_dx: number }[];
}
const FIXTURES = (
  JSON.parse(readFileSync(`${DIR}/fixtures.json`, 'utf8')) as { fixtures: Fixture[] }
).fixtures;
const GTEX0 = FIXTURES.find((f) => f.file === 'gtex/level-0.dcm')!;
const CPTAC = FIXTURES.find((f) => f.file === 'cptac/level-0.dcm')!;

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
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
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

/** Mean RGB and sharpness (as fixtures.json measures it) of a screen rectangle. */
async function measureScreen(
  page: Page,
  clip: { x: number; y: number; width: number; height: number }
) {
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
    let dx = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        sum[0] += d[i]!;
        sum[1] += d[i + 1]!;
        sum[2] += d[i + 2]!;
        if (x > 0) {
          const l = (j: number) => 0.299 * d[j]! + 0.587 * d[j + 1]! + 0.114 * d[j + 2]!;
          dx += Math.abs(l(i) - l(i - 4));
        }
      }
    }
    const n = c.width * c.height;
    return { mean: sum.map((v) => v / n), sharpness: dx / (c.height * (c.width - 1)) };
  }, shot.toString('base64'));
}

async function nothingIdentifying(page: Page, consoleLines: string[]): Promise<void> {
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(SENTINEL);
  const stored = await page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  );
  expect(stored).not.toMatch(SENTINEL);
  expect(consoleLines.join('\n')).not.toMatch(SENTINEL);
}

test('a JPEG baseline DICOM slide of two files: one slide, crisp at 1:1, its µm/px, an overlay and the ruler on its pixels', async ({
  page,
}) => {
  const lines = watchConsole(page);
  await openPathology(page);
  await openLocal(page, ['gtex/level-1.dcm', 'gtex/level-0.dcm']);
  await expect(slideMeta(page)).toContainText(
    '1,920 × 1,440 px · 2 levels · 0.494 µm/px (≈ 20× objective, from the slide file)'
  );
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByText('0.4942 µm/px (≈ 20× objective, from the slide file)')).toBeVisible();
  await page.getByRole('button', { name: 'Hide details' }).click();

  // Slide pixels (1:1, #287 PV4), then the full-resolution tile at column 3, row 3 (level-0 720 to 960 on both axes).
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const c: Pt = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
  const at = await readout(page, c);
  const off = await readout(page, [c[0] + 100, c[1] + 100]);
  expect([off[0] - at[0], off[1] - at[1]], 'one slide pixel per screen pixel').toEqual([100, 100]);
  await page.mouse.move(box.x + 5, box.y + 5);
  await settled(page);
  const k = 3 * GTEX0.tiles[0] + 3;
  const [tw] = GTEX0.tile;
  // The tile's inside on screen, 2 px further in for the readout's rounding.
  const inset = GTEX0.inset + 2;
  const x0 = 3 * tw + inset;
  const y0 = 3 * tw + inset;
  const size = tw - 2 * inset;
  const shown = await measureScreen(page, {
    x: c[0] + (x0 - at[0]),
    y: c[1] + (y0 - at[1]),
    width: size,
    height: size,
  });
  const ref = GTEX0.tile_inner[k]!;
  shown.mean.forEach((v, i) =>
    expect(Math.abs(v - ref.mean_rgb[i]!), `channel ${i} of the tile's colour`).toBeLessThan(4)
  );
  // A tile from the half-resolution level, enlarged, would be far less sharp.
  expect(shown.sharpness, 'sharpness at 1:1 against Pillow decoding the frame').toBeGreaterThan(
    0.8 * ref.mean_abs_dx
  );

  // A product overlay in level-0 pixels lands on those pixels.
  const level0: Pt[] = [
    [at[0] - 150, at[1] - 100],
    [at[0] + 150, at[1] + 100],
  ];
  const fc = {
    type: 'FeatureCollection',
    features: level0.map(([x, y]) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [x, y] },
      properties: {},
    })),
  };
  await panel(page)
    .getByRole('radiogroup', { name: 'Coordinates in the file' })
    .getByRole('radio', { name: 'Pixels' })
    .click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Add product' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'cells.geojson',
    mimeType: 'application/geo+json',
    buffer: Buffer.from(JSON.stringify(fc)),
  });
  await settled(page);
  const findMarkers = () =>
    page.evaluate(() => {
      const cv = document.querySelector<HTMLCanvasElement>(
        '[data-testid="pathology-vector-canvas"]'
      )!;
      const r = cv.getBoundingClientRect();
      const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
      const found: { x: number; y: number; n: number }[] = [];
      for (let y = 0; y < cv.height; y++) {
        for (let x = 0; x < cv.width; x++) {
          if (d[(y * cv.width + x) * 4 + 3]! < 200) continue;
          const hit = found.find((f) => Math.hypot(f.x / f.n - x, f.y / f.n - y) < 12);
          if (hit) {
            hit.x += x;
            hit.y += y;
            hit.n++;
          } else found.push({ x, y, n: 1 });
        }
      }
      return found
        .filter((f) => f.n >= 8)
        .map((f) => [
          r.left + ((f.x / f.n + 0.5) * r.width) / cv.width,
          r.top + ((f.y / f.n + 0.5) * r.height) / cv.height,
        ]);
    });
  // The file is read in a worker: the markers come once it is.
  await expect.poll(async () => (await findMarkers()).length).toBe(2);
  await settled(page);
  const onTheirPixels = async (label: string) => {
    const found = await findMarkers();
    expect(found, label).toHaveLength(2);
    for (const m of found) {
      const got = await readout(page, m as Pt);
      const best = Math.min(...level0.map((q) => Math.hypot(q[0] - got[0], q[1] - got[1])));
      expect(best, `${label}: marker at ${got}`).toBeLessThanOrEqual(1.5);
    }
  };
  await onTheirPixels('upright');
  // Turned and mirrored, the markers stay on their pixels.
  await page.getByRole('button', { name: 'Turn right', exact: true }).click();
  await page.getByRole('button', { name: 'Mirror', exact: true }).click();
  await page.mouse.move(box.x + 5, box.y + 5);
  await settled(page);
  await expect.poll(async () => (await findMarkers()).length).toBe(2);
  await settled(page);
  await onTheirPixels('turned right and mirrored');
  await page.getByRole('button', { name: 'Mirror', exact: true }).click();
  await page.getByRole('button', { name: 'Turn left', exact: true }).click();
  await page.mouse.move(box.x + 5, box.y + 5);
  await settled(page);

  // The ICC profile from the header (0028,2000) is offered and applied through LittleCMS.
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByTestId('slide-colour-profile')).toContainText('not applied');
  await page
    .getByRole('group', { name: 'Slide display' })
    .getByRole('switch', { name: /Apply the slide's colour profile/ })
    .check();
  await expect(page.getByTestId('slide-colour-profile')).toContainText('applied');
  await expect(page.getByTestId('slide-colour-profile')).not.toContainText('not applied');
  await page.getByRole('button', { name: 'Hide details' }).click();
  await page.mouse.move(box.x + 5, box.y + 5);
  await expect
    .poll(
      async () => {
        await settled(page);
        const now = await measureScreen(page, {
          x: c[0] + (x0 - at[0]),
          y: c[1] + (y0 - at[1]),
          width: size,
          height: size,
        });
        return Math.max(...now.mean.map((v, i) => Math.abs(v - shown.mean[i]!)));
      },
      { message: 'the view changes with the profile' }
    )
    .toBeGreaterThan(1);

  // The ruler: 300 px across reads 300 × 0.4942 µm.
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  const a = await readout(page, [c[0] - 150, c[1] + 150]);
  const b = await readout(page, [c[0] + 150, c[1] + 150]);
  await page.mouse.move(c[0] - 150, c[1] + 150);
  await page.mouse.down();
  await page.mouse.move(c[0] + 150, c[1] + 150, { steps: 10 });
  await page.mouse.up();
  const ruler = page.getByRole('status', { name: 'Distance measurement' });
  await expect(ruler).toBeVisible();
  const m = /^([\d.]+) (mm|µm)$/.exec((await ruler.innerText()).trim())!;
  const microns = Number(m[1]) * (m[2] === 'mm' ? 1000 : 1);
  expect(Math.abs(microns - (b[0] - a[0]) * 0.4942)).toBeLessThanOrEqual(2 * 0.4942 + 0.1);
  await page.getByRole('button', { name: 'Pan', exact: true }).click();

  await nothingIdentifying(page, lines);
  expect(lines.filter((l) => /pageerror|Tile .* failed/.test(l))).toEqual([]);
});

test('a JPEG 2000 DICOM slide opens and a model runs on it in the inference worker', async ({
  page,
}) => {
  const lines = watchConsole(page);
  await openPathology(page);
  // The example first: it brings the example tissue model (4 µm/px).
  await page
    .getByRole('region', { name: 'Whole-slide viewer' })
    .getByRole('button', { name: 'Open the example' })
    .click();
  await expect(
    panel(page).getByTestId('example-row').getByRole('button', { name: 'Run on whole slide' })
  ).toBeFocused({ timeout: 10_000 });
  await openLocal(page, ['cptac/level-0.dcm']);
  await expect(slideMeta(page)).toContainText(
    '1,024 × 768 px · 1 level · 4.002 µm/px (≈ 2.5× objective, from the slide file)'
  );
  await settled(page);
  // A tile of tissue is drawn in the colours Pillow decodes (column 3, row 1: level-0 x 768 to 1024, y 256 to 512).
  const box = (await viewer(page).boundingBox())!;
  const a: Pt = [box.x + box.width / 2, box.y + box.height / 2];
  const b: Pt = [a[0] + 200, a[1] + 150];
  const la = await readout(page, a);
  const lb = await readout(page, b);
  const scale = 200 / (lb[0] - la[0]);
  const toScreen = (p: Pt): Pt => [a[0] + (p[0] - la[0]) * scale, a[1] + (p[1] - la[1]) * scale];
  await page.mouse.move(box.x + 5, box.y + 5);
  const ref = CPTAC.tile_inner[1 * CPTAC.tiles[0] + 3]!;
  const [x0, y0] = toScreen([768 + 32, 256 + 32]);
  const [x1, y1] = toScreen([1024 - 32, 512 - 32]);
  await expect
    .poll(
      async () => {
        const shown = await measureScreen(page, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
        return Math.max(...shown.mean.map((v, i) => Math.abs(v - ref.mean_rgb[i]!)));
      },
      { message: "the tile's colours against Pillow's decoding" }
    )
    .toBeLessThan(6);

  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({
    timeout: 60_000,
  });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Result JSON/ }).click();
  const json = JSON.parse(readFileSync((await (await download).path())!).toString('utf8'));
  expect(json.slide.mpp).toEqual({ x: 4.0016, y: 4.0016, source: 'file' });
  const counts = json.result.labelCounts as Record<string, number>;
  const tissue = (counts['1'] ?? 0) / (json.result.width * json.result.height);
  // Real tissue: the bottom row and the right of this corner of the slide; the rest is glass.
  expect(tissue).toBeGreaterThan(0.05);
  expect(tissue).toBeLessThan(0.5);
  expect(JSON.stringify(json)).not.toMatch(SENTINEL);
  expect((await download).suggestedFilename()).not.toMatch(SENTINEL);
  await nothingIdentifying(page, lines);
  expect(lines.filter((l) => /pageerror/.test(l))).toEqual([]);
});
