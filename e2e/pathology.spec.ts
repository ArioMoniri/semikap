import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { expect, test, type Download, type Page } from '@playwright/test';
import { buildCzi, cziSamples } from './fixtures/czi';
import { loadJ2kEncoder, samplesOf, wrapJp2 } from './fixtures/jp2k';
import { buildMrxs } from './fixtures/mrxs';
import { buildPyramidalOmeTiff } from './fixtures/ome-tiff';
import { solidJpeg } from './fixtures/raster';

// Pathology mode end to end, against the production build. Viewing, running
// and exporting use the example that comes with the app: a real H&E section
// (colon, CPTAC-COAD collection of the public archive IDC, CC BY 4.0; see
// examples/pathology/README.md), 2560 x 1024 px at 4 µm/px, the resolution
// the example model reads, so a run is 40 patches and the result is as large
// as the slide. The format readers (OME-TIFF, 16-bit, JPEG 2000, MRXS, CZI)
// are checked with containers built here, because those tests assert where
// known pixels land; no real slide comes in each of those containers at a
// size that can be committed. The suite needs no network. The real SAM
// download test only runs with E2E_SAM=1.

const EXAMPLES = join(process.cwd(), 'examples/pathology');
/** The example slide: a real tissue section, 2560 x 1024 px at 4 µm/px. */
const SLIDE = 'colon_he_cptac_coad.jpg';
const SLIDE_STEM = 'colon_he_cptac_coad';
const SLIDE_W = 2560;
const SLIDE_H = 1024;
const SLIDE_MPP = 4;
/**
 * Share of the slide the example model marks as tissue: 941,569 of 2,621,440 px
 * (35.918 %) with onnxruntime on libjpeg-turbo's decode. JPEG decoders differ by
 * a few pixels, far less than the 0.1 percentage point allowed either side.
 */
const TISSUE_SHARE = [0.35818, 0.36018] as const;

// Requests made by the app's service worker bypass page.route().
test.use({ serviceWorkers: 'block' });

async function openPathology(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Force the <input type=file> picker and anchor downloads so Playwright can
  // drive file choosers and capture downloads.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  return errors;
}

/** Show one of the four step tabs in the left panel. */
async function step(page: Page, name: 'Open' | 'Run' | 'Segment' | 'Export') {
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name }).click();
}

async function loadExampleKit(page: Page) {
  await step(page, 'Open');
  await page.getByRole('radio', { name: 'Examples' }).click();
  // One click opens the slide and its model.
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText(SLIDE);
  await expect(meta).toContainText('2,560 × 1,024 px');
  // #263: µm/px with the objective it corresponds to.
  await expect(meta).toContainText('4.000 µm/px (≈ 2.5× objective, from the sidecar file)');
  // #263: in pathology "reference" means ground truth; the example model is called an example.
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask (example model)');
}

async function pickFileVia(
  page: Page,
  button: RegExp | string,
  file: { name: string; buffer: Buffer }
) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await chooser).setFiles({ ...file, mimeType: 'application/octet-stream' });
}

/**
 * Choose a file on disk by its path. Playwright streams it, so a real slide
 * over 50 MB can be chosen (a buffer is capped at 50 MB).
 */
async function pickPathVia(page: Page, button: RegExp | string, path: string) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await chooser).setFiles(path);
}

/** Review › Pathology › Run: add a model through the Add model sheet; it is loaded at once. */
async function addPathologyModel(page: Page, files: Array<{ name: string; buffer: Buffer }>) {
  await page.getByTestId('pathology-run-picker').getByTestId('run-add-model').click();
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  await sheet.getByTestId('model-files').setInputFiles(files.map((f) => ({ ...f, mimeType: 'application/octet-stream' })));
  const save = sheet.getByTestId('add-model-save');
  await expect(save).toHaveText(/^(Add to Library|Add anyway)$/, { timeout: 30_000 });
  await save.click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
}

/** Overlay canvas pixels with alpha > 0, split by dominant channel. */
async function overlayPixels(page: Page) {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return { total: 0, green: 0, blue: 0 };
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let total = 0;
    let green = 0;
    let blue = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! === 0) continue;
      total++;
      if (d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!) green++;
      if (d[i + 2]! > d[i]! && d[i + 2]! > d[i + 1]!) blue++;
    }
    return { total, green, blue };
  });
}

async function viewerBox(page: Page) {
  const box = await page.getByTestId('pathology-viewer').boundingBox();
  if (!box) throw new Error('viewer not visible');
  return box;
}

/** Level-0 pixel under the cursor, read from the probe readout. */
async function probeAt(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const text = await page.getByRole('status', { name: 'Cursor position' }).innerText();
  const m = /(-?\d+), (-?\d+) px/.exec(text);
  if (!m) throw new Error(`no probe reading in "${text}"`);
  return [Number(m[1]), Number(m[2])];
}

/** Statistics of a screenshot of the viewer, computed in the page (the
 *  tile canvas may be WebGL, which cannot be read back directly). */
async function viewerShot(page: Page) {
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
    const at = (fx: number) => d[((c.height >> 1) * c.width + Math.round(c.width * fx)) * 4]!;
    let n = 0;
    let teal = 0;
    for (let i = 0; i < d.length; i += 4 * 97) {
      n++;
      if (d[i + 1]! > d[i]! + 40 && d[i + 2]! > d[i]! + 40) teal++;
    }
    return { left: at(0.3), right: at(0.7), teal: teal / n };
  }, png.toString('base64'));
}

async function saveDownload(
  page: Page,
  click: () => Promise<void>,
  count = 1
): Promise<Download[]> {
  const downloads: Download[] = [];
  const done = new Promise<void>((resolve) => {
    const onDownload = (d: Download) => {
      downloads.push(d);
      if (downloads.length === count) {
        page.off('download', onDownload);
        resolve();
      }
    };
    page.on('download', onDownload);
  });
  await click();
  await done;
  return downloads;
}

async function bytesOf(d: Download) {
  return readFileSync(await d.path());
}

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

test('example kit: open, navigate, run the tissue model, measure and export', async ({ page }) => {
  const errors = await openPathology(page);
  await loadExampleKit(page);

  // Navigation. Zooming in shrinks the slide distance between two screen
  // points; panning moves the slide under a fixed screen point.
  const box = await viewerBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const spanAt = async () => {
    const a = await probeAt(page, cx - 100, cy);
    const b = await probeAt(page, cx + 100, cy);
    return b[0] - a[0];
  };
  const fitSpan = await spanAt();
  expect(fitSpan).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(spanAt).toBeLessThan(fitSpan * 0.8);
  const before = await probeAt(page, cx, cy);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 150, cy, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await probeAt(page, cx, cy))[0]).toBeGreaterThan(before[0] + 20);
  await page.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(spanAt).toBeGreaterThan(fitSpan * 0.9);

  // Inference on the whole slide paints the model colour (#22c55e) and opens Export.
  await step(page, 'Run');
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect
    .poll(async () => (await overlayPixels(page)).green, { timeout: 60_000 })
    .toBeGreaterThan(1000);
  await expect(page.getByRole('button', { name: /Overlay PNG/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible();
  // #263: the summary names the analysed area, glass included, not the tissue.
  await step(page, 'Run');
  const lastRun = page.getByRole('region', { name: 'Last run' });
  await expect(lastRun).toContainText(/Analysed area [\d.]+ mm², 2 classes found/);
  await expect(lastRun).toContainText('Shares are of the analysed area, glass included, not of the tissue.');
  await step(page, 'Export');

  // Reset keeps the model overlay.
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.waitForTimeout(500);
  expect((await overlayPixels(page)).green).toBeGreaterThan(1000);

  // Measurement: drag 200 screen px; the line and its length stay after release.
  // The slide pixels at the two ends, from the cursor readout.
  const rulerFrom = await probeAt(page, cx - 100, cy + 40);
  const rulerTo = await probeAt(page, cx + 100, cy + 40);
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.mouse.move(cx - 100, cy + 40);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy + 40, { steps: 10 });
  await page.mouse.up();
  const ruler = page.getByRole('status', { name: 'Distance measurement' });
  // Over a millimetre on this slide, so the length is given in mm.
  await expect(ruler).toContainText('mm');
  await page.mouse.move(cx, cy - 100);
  await page.waitForTimeout(400);
  await expect(ruler).toBeVisible();
  const rulerText = (await ruler.innerText()).trim();
  const microns = Number(/^([\d.]+) mm$/.exec(rulerText)?.[1]) * 1000;
  // The ruler is exact: the length between the two slide pixels the cursor
  // readout gave for its ends, at 4 µm/px. ±0.5 % covers the readout's
  // rounding (0.01 mm, and whole pixels at the ends).
  const expectedMicrons =
    Math.hypot(rulerTo[0] - rulerFrom[0], rulerTo[1] - rulerFrom[1]) * SLIDE_MPP;
  expect(Math.abs(microns - expectedMicrons) / expectedMicrons).toBeLessThan(0.005);

  // A brush stroke for the annotation export.
  await page.getByRole('button', { name: 'Brush', exact: true }).click();
  await page.mouse.move(cx - 30, cy - 30);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy - 30, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();

  // Exports.
  const [overlay] = await saveDownload(page, () =>
    page.getByRole('button', { name: /Overlay PNG/ }).click()
  );
  expect(overlay!.suggestedFilename()).toMatch(
    /^colon_he_cptac_coad__Tissue_mask_example_model__\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d__overlay\.png$/
  );
  expect([...(await bytesOf(overlay!)).subarray(0, 8)]).toEqual(PNG_MAGIC);
  const stem = overlay!.suggestedFilename().replace(/__overlay\.png$/, '');

  const [labels] = await saveDownload(page, () =>
    page.getByRole('button', { name: /Label mask PNG/ }).click()
  );
  expect(labels!.suggestedFilename()).toBe(`${stem}__labels.png`);
  const labelPng = await bytesOf(labels!);
  expect([...labelPng.subarray(0, 8)]).toEqual(PNG_MAGIC);
  // The slide and the model are both at 4 µm/px: the label mask is as large as the slide.
  expect(labelPng.readUInt32BE(16)).toBe(SLIDE_W);
  expect(labelPng.readUInt32BE(20)).toBe(SLIDE_H);
  expect(labelPng[25]).toBe(0); // greyscale

  const [json] = await saveDownload(page, () =>
    page.getByRole('button', { name: /Result JSON/ }).click()
  );
  expect(json!.suggestedFilename()).toBe(`${stem}.json`);
  const sidecar = JSON.parse((await bytesOf(json!)).toString('utf8'));
  expect(sidecar.researchUseOnly).toBe(true);
  expect(sidecar.statement).toMatch(/Research use only/);
  expect(sidecar.slide.mpp).toEqual({ x: SLIDE_MPP, y: SLIDE_MPP, source: 'sidecar' });
  // The example's licence (CC BY 4.0) goes with work made from it: source and credit are in the file.
  const credit = JSON.parse(readFileSync(join(EXAMPLES, `${SLIDE_STEM}.json`), 'utf8'));
  expect(sidecar.slide.source).toMatchObject({
    title: 'DICOM converted Slide Microscopy images for the CPTAC-COAD collection',
    creators: expect.stringMatching(/^Clunie, D\., .*Fedorov, A\.$/),
    doi: '10.5281/zenodo.12666784',
    license: 'CC BY 4.0',
    licenseUrl: credit.licenseUrl,
    changes: expect.stringMatching(/^Changed: /),
    attribution: credit.attribution,
  });
  expect(sidecar.slide.sha256).toBe(
    createHash('sha256')
      .update(readFileSync(join(EXAMPLES, SLIDE)))
      .digest('hex')
  );
  expect(sidecar.result.transparentLabel).toBe(0);
  expect(sidecar.model.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(sidecar.model.labels).toEqual({ 0: 'background', 1: 'tissue' });
  expect(sidecar.result.width).toBe(SLIDE_W);
  expect(sidecar.result.height).toBe(SLIDE_H);
  const counts = sidecar.result.labelCounts as Record<string, number>;
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(SLIDE_W * SLIDE_H);
  // The section covers a little over a third of this field; the rest is bare glass.
  expect(counts['1']! / (SLIDE_W * SLIDE_H)).toBeGreaterThan(TISSUE_SHARE[0]);
  expect(counts['1']! / (SLIDE_W * SLIDE_H)).toBeLessThan(TISSUE_SHARE[1]);
  expect(sidecar.files.overlay).toBe(`${stem}__overlay.png`);
  // The file has the length in full; the readout is the same length to 0.01 mm.
  expect(`${(sidecar.measurement.microns / 1000).toFixed(2)} mm`).toBe(rulerText);
  // In full, the length is within 0.5 % of the ends' readout, and is its
  // length in pixels at 4 µm/px.
  expect(Math.abs(sidecar.measurement.microns - expectedMicrons) / expectedMicrons).toBeLessThan(0.005);
  expect(sidecar.measurement.microns).toBeCloseTo(sidecar.measurement.pixels * SLIDE_MPP, 6);
  for (const [got, want] of [
    [sidecar.measurement.start, rulerFrom],
    [sidecar.measurement.end, rulerTo],
  ] as Array<[[number, number], [number, number]]>) {
    expect(Math.abs(got[0] - want[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(got[1] - want[1])).toBeLessThanOrEqual(1);
  }

  const annotations = await saveDownload(
    page,
    () => page.getByRole('button', { name: /Brush mask and measurement/ }).click(),
    2
  );
  const names = annotations.map((d) => d.suggestedFilename()).sort();
  expect(names[0]).toMatch(new RegExp(`^${SLIDE_STEM}__annotations__.*\\.json$`));
  expect(names[1]).toMatch(new RegExp(`^${SLIDE_STEM}__annotations__.*\\.png$`));
  const annJson = JSON.parse(
    (await bytesOf(annotations.find((d) => d.suggestedFilename().endsWith('.json'))!)).toString(
      'utf8'
    )
  );
  expect(annJson.researchUseOnly).toBe(true);
  expect(annJson.mask.level0).toEqual({ x: 0, y: 0, width: SLIDE_W, height: SLIDE_H });

  // Current view PNG: the slide and its layers as on screen, at the
  // viewer's size in device pixels (DPR 1 here), and under it a band of two
  // 28 px rows: the scale bar and the key (#287 PV4), then the caption with
  // the display settings (#286). e2e/pathology-scale.spec.ts measures the bar.
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.waitForTimeout(400);
  const screen = await page.screenshot({ clip: box, animations: 'disabled' });
  const [view] = await saveDownload(page, () =>
    page.getByRole('button', { name: /Current view PNG/ }).click()
  );
  const viewPng = await bytesOf(view!);
  expect([...viewPng.subarray(0, 8)]).toEqual(PNG_MAGIC);
  const viewSize = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="pathology-viewer"] [role="img"][aria-label="Slide"]')!;
    const r = c.getBoundingClientRect();
    return { width: Math.round(r.width * devicePixelRatio), height: Math.round(r.height * devicePixelRatio) };
  });
  expect(viewPng.readUInt32BE(16)).toBe(viewSize.width);
  expect(viewPng.readUInt32BE(20)).toBe(viewSize.height + 56);
  // Its middle (clear of the tool bar, the readouts and the navigator) is
  // the picture on screen, pixel for pixel, and holds tissue.
  const match = await page.evaluate(
    async ({ file, shot }) => {
      const decode = async (b64: string) => {
        const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        return { w: c.width, h: c.height, d: ctx.getImageData(0, 0, c.width, c.height).data };
      };
      const a = await decode(file);
      const b = await decode(shot);
      // The picture, without the caption band under it.
      a.h = b.h;
      let diff = 0;
      let n = 0;
      let stained = 0;
      for (let y = Math.round(a.h * 0.2); y < Math.round(a.h * 0.8); y++) {
        for (let x = Math.round(a.w * 0.2); x < Math.round(a.w * 0.8); x++) {
          const i = (y * a.w + x) * 4;
          const j = (y * b.w + x) * 4;
          for (let k = 0; k < 3; k++) diff += Math.abs(a.d[i + k]! - b.d[j + k]!);
          n++;
          // Tissue (stained, or tinted by the mask) is coloured; glass and
          // the background around the slide are grey.
          const r = a.d[i]!;
          const g = a.d[i + 1]!;
          const bl = a.d[i + 2]!;
          if (Math.max(r, g, bl) - Math.min(r, g, bl) > 30) stained++;
        }
      }
      return { meanDiff: diff / (n * 3), stained: stained / n };
    },
    { file: viewPng.toString('base64'), shot: screen.toString('base64') }
  );
  expect(match.meanDiff).toBeLessThan(2);
  expect(match.stained).toBeGreaterThan(0.1);

  expect(errors).toEqual([]);
});

test('local files: pyramidal OME-TIFF, uncalibrated JPEG and the visible-region run', async ({
  page,
}) => {
  const errors = await openPathology(page);

  const tiff = buildPyramidalOmeTiff({ width: 2048, height: 1536, levels: 3, mpp: 0.25 });
  await pickFileVia(page, 'Open slide', { name: 'fixture.ome.tif', buffer: Buffer.from(tiff) });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('fixture.ome.tif');
  await expect(meta).toContainText('2,048 × 1,536 px · 3 levels · 0.250 µm/px (≈ 40× objective, from the slide file) · OME');
  // Slide info is in Details (the top bar toggle).
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByText('L2: 512 × 384 px')).toBeVisible();
  await expect(page.getByText('0.2500 µm/px (≈ 40× objective, from the slide file)')).toBeVisible();

  // The example image opened as a plain file (without its sidecar) has no
  // calibration: running is blocked until a resolution is entered.
  await pickFileVia(page, 'Open slide', {
    name: SLIDE,
    buffer: readFileSync(join(EXAMPLES, SLIDE)),
  });
  await expect(meta).toContainText('resolution unknown');
  // The previous viewer is torn down, not left behind under the new one.
  await expect(
    page.locator('[data-testid="pathology-viewer"] > .openseadragon-container')
  ).toHaveCount(1);
  await expect(page.getByTestId('pathology-overlay-canvas')).toHaveCount(1);
  await step(page, 'Run');
  // Models are added through the Add model sheet; a pathology model loads at once.
  await addPathologyModel(page, [
    { name: 'tissue_mask.onnx', buffer: readFileSync(join(EXAMPLES, 'tissue_mask.onnx')) },
    { name: 'tissue_mask.json', buffer: readFileSync(join(EXAMPLES, 'tissue_mask.json')) },
  ]);
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
  await expect(page.getByRole('button', { name: 'Run on whole slide' })).toBeDisabled();
  await page.getByLabel('Resolution').fill(String(SLIDE_MPP));
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(meta).toContainText('4.000 µm/px');

  // Zoom into the middle of the section and run on what is visible only.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Run on visible area' }).click();
  await expect
    .poll(async () => (await overlayPixels(page)).green, { timeout: 60_000 })
    .toBeGreaterThan(100);
  const [json] = await saveDownload(page, () =>
    page.getByRole('button', { name: /Result JSON/ }).click()
  );
  const sidecar = JSON.parse((await bytesOf(json!)).toString('utf8'));
  expect(sidecar.slide.mpp.source).toBe('manual');
  expect(sidecar.result.roi.width).toBeLessThan(SLIDE_W);
  expect(sidecar.result.roi.width).toBeGreaterThan(SLIDE_W / 8);

  expect(errors).toEqual([]);
});

test('error states: unsupported files, broken TIFF and rejected manifests', async ({ page }) => {
  await openPathology(page);
  const alert = page.getByRole('alert').first();

  await pickFileVia(page, 'Open slide', { name: 'notes.txt', buffer: Buffer.from('not an image') });
  // Said once, under the picker, naming the file once (e2e/pathology-example.spec.ts has the detail).
  await expect(alert).toHaveText('notes.txt is not a supported slide.');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(alert).toHaveCount(0);

  const broken = Buffer.concat([
    Buffer.from([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0x7f]),
    Buffer.alloc(64),
  ]);
  await pickFileVia(page, 'Open slide', { name: 'broken.svs', buffer: broken });
  await expect(alert).toContainText('Aperio SVS file broken.svs could not be opened');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(alert).toHaveCount(0);

  // A failed load keeps the slide that was already open.
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText(SLIDE);
  await page.getByRole('radio', { name: 'Local' }).click();
  await pickFileVia(page, 'Open slide', {
    name: 'notes.txt',
    buffer: Buffer.from('still not an image'),
  });
  await expect(alert).toHaveText('notes.txt is not a supported slide.');
  await expect(meta).toContainText(SLIDE);
  await expect(page.getByTestId('pathology-slide-current')).toContainText(SLIDE);

  const onnx = {
    name: 'tissue_mask.onnx',
    buffer: readFileSync(join(EXAMPLES, 'tissue_mask.onnx')),
  };
  const good = JSON.parse(readFileSync(join(EXAMPLES, 'tissue_mask.json'), 'utf8'));
  const cases: Array<[string, Buffer, RegExp]> = [
    ['not-json.json', Buffer.from('{ name: '), /not valid JSON/],
    [
      'no-labels.json',
      Buffer.from(JSON.stringify({ ...good, output: { type: 'segmentation', labels: {} } })),
      /label/,
    ],
    [
      'bad-patch.json',
      Buffer.from(JSON.stringify({ ...good, patch: [255.5, 256] })),
      /whole numbers/,
    ],
    [
      'bad-colour.json',
      Buffer.from(JSON.stringify({ ...good, output: { ...good.output, colors: { 1: 'green' } } })),
      /#rrggbb/,
    ],
    [
      'wrong-sha.json',
      Buffer.from(JSON.stringify({ ...good, sha256: '0'.repeat(64) })),
      /does not belong to tissue_mask\.onnx/,
    ],
  ];
  await step(page, 'Run');
  // The Add model sheet checks the manifest before anything is added.
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  for (const [name, buffer, message] of cases) {
    await page.getByTestId('pathology-run-picker').getByTestId('run-add-model').click();
    await sheet.getByTestId('model-files').setInputFiles([
      { ...onnx, mimeType: 'application/octet-stream' },
      { name, buffer, mimeType: 'application/json' },
    ]);
    const check = sheet.getByTestId('model-check');
    await expect(check).toContainText(message);
    await expect(sheet.getByTestId('add-model-save')).toBeDisabled();
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();
  }
  // The example model loaded earlier is still the active one.
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
});

test('a z-stack says which focal plane is shown, and a model runs only if it names the plane (#284)', async ({ page }) => {
  const errors = await openPathology(page);
  await loadExampleKit(page);
  // Two focal planes of real pixels (scripts/build_zstack_fixture.py, from the example slide).
  await page.getByRole('radio', { name: 'Local' }).click();
  await pickFileVia(page, 'Open slide', {
    name: 'zstack_2planes.ome.tif',
    buffer: readFileSync(join(process.cwd(), 'tests/fixtures/pathology/zstack_2planes.ome.tif')),
  });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('128 × 96 px · 1 level · 4.002 µm/px');
  await expect(meta).toContainText('Focal plane 1 of 2 shown');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByText('Focal plane 1 of 2 shown. Choose under Channels and focal planes.')).toBeVisible();
  await page.getByRole('button', { name: 'Hide details' }).click();

  // The example model does not say which plane it takes: not run, and the reason is given.
  await step(page, 'Run');
  const run = page.getByRole('button', { name: 'Run on whole slide' });
  await expect(run).toBeDisabled();
  await expect(page.getByText(/This slide has 2 focal planes\. The model does not say which focal plane it takes/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run on visible area' })).toBeDisabled();

  // The same model, with a manifest that names the plane shown.
  const manifest = JSON.parse(readFileSync(join(EXAMPLES, 'tissue_mask.json'), 'utf8'));
  await addPathologyModel(page, [
    { name: 'tissue_mask.onnx', buffer: readFileSync(join(EXAMPLES, 'tissue_mask.onnx')) },
    {
      name: 'tissue_mask.json',
      buffer: Buffer.from(JSON.stringify({ ...manifest, name: 'Tissue mask, plane 1', inputFocalPlane: 1 })),
    },
  ]);
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask, plane 1');
  await expect(run).toBeEnabled();
  await expect(page.getByText(/This slide has 2 focal planes/)).toHaveCount(0);

  // Another plane shown (A1): the model that takes plane 1 is not run, and says which to choose.
  await step(page, 'Open');
  await page.getByLabel('Focal plane', { exact: true }).selectOption({ label: 'Plane 2 of 2' });
  await expect(meta).toContainText('Focal plane 2 of 2 shown');
  await step(page, 'Run');
  await expect(run).toBeDisabled();
  await expect(page.getByText(/takes focal plane 1, but plane 2 is shown\. Choose plane 1 under Focal plane/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('SAM: a preset downloads through the CSP and failures are reported', async ({ page }) => {
  await openPathology(page);
  // Hugging Face redirects resolve URLs to its CDN (us.aws.cdn.hf.co and
  // similar). Serve stand-ins so the test stays offline; the page's CSP is
  // still enforced before routing, so a blocked host fails here.
  const cors = { 'access-control-allow-origin': '*' };
  for (const host of [
    'https://huggingface.co/**',
    'https://us.aws.cdn.hf.co/**',
    'https://example.org/**',
  ]) {
    await page.route(host, (route) =>
      route.fulfill({ status: 200, headers: cors, body: Buffer.from('not a real onnx file') })
    );
  }
  const status = (url: string) =>
    page.evaluate(
      (u) =>
        fetch(u).then(
          (r) => String(r.status),
          (e: Error) => e.message
        ),
      url
    );
  expect(await status('https://us.aws.cdn.hf.co/repos/x/model.onnx')).toBe('200');
  expect(await status('https://example.org/model.onnx')).not.toBe('200'); // not in connect-src
  await loadExampleKit(page);
  await step(page, 'Segment');
  await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
  await expect(page.getByTestId('pathology-sam-model')).toContainText('SAM 2.1 Tiny');

  // Text prompts are hidden for checkpoints without text support.
  await page.getByRole('button', { name: 'Place region' }).click();
  const box = await viewerBox(page);
  // The SAM layer takes the pointer; the cursor readout must keep working.
  await expect(page.getByTestId('pathology-sam-overlay')).toHaveClass(/cursor-crosshair/);
  const left = await probeAt(page, box.x + box.width / 2 - 100, box.y + box.height / 2);
  const right = await probeAt(page, box.x + box.width / 2 + 100, box.y + box.height / 2);
  expect(right[0]).toBeGreaterThan(left[0]);
  // A click off the slide says so, in the readouts and not hidden under them.
  // (The slide is wide: it fills the viewer's width, with empty bands above and below.)
  await page.mouse.click(box.x + box.width / 2, box.y + 120);
  const missed = page.getByRole('status').filter({ hasText: 'That click was outside the slide.' });
  await expect(missed).toBeVisible();
  const [m, meta] = [(await missed.boundingBox())!, (await page.getByRole('status', { name: 'Slide metadata' }).boundingBox())!];
  expect(m.y + m.height <= meta.y || meta.y + meta.height <= m.y).toBe(true);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // A 2048 px region centred on the middle of the 2560 x 1024 px slide starts at x = 1280 - 1024.
  await expect(page.getByText(/Region at \(256, 0\), 2048 × 2048 px/)).toBeVisible();

  // The stand-in encoder cannot run; the error must be visible in pathology mode.
  await page.getByRole('button', { name: 'Encode region' }).click();
  await expect(page.getByRole('alert').first()).toContainText('SAM encode failed');
});

test('16-bit slides: one display window for the whole slide, adjustable', async ({ page }) => {
  const errors = await openPathology(page);
  // Left half 1000, right half 3000.
  const tiff = buildPyramidalOmeTiff({
    width: 1024,
    height: 512,
    levels: 2,
    photometric: 'gray16',
    gray16: (x) => (x < 512 ? 1000 : 3000),
  });
  await pickFileVia(page, 'Open slide', { name: 'fluo16.ome.tif', buffer: Buffer.from(tiff) });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('fluo16');
  const window = page.getByRole('group', { name: 'Display window' });
  await expect(window.getByLabel('Minimum')).toHaveValue('1000');
  await expect(window.getByLabel('Maximum')).toHaveValue('3000');

  // At fit the slide spans the viewer's width: sample both halves.
  await expect.poll(async () => (await viewerShot(page)).left).toBeLessThan(10);
  await expect.poll(async () => (await viewerShot(page)).right).toBeGreaterThan(245);

  await window.getByLabel('Minimum').fill('0');
  await window.getByLabel('Maximum').fill('4000');
  await window.getByRole('button', { name: 'Apply' }).click();
  // 1000 / 4000 → 64, 3000 / 4000 → 191.
  await expect.poll(async () => (await viewerShot(page)).left).toBeGreaterThan(55);
  await expect.poll(async () => (await viewerShot(page)).right).toBeLessThan(200);
  await window.getByRole('button', { name: 'Automatic' }).click();
  await expect(window.getByLabel('Maximum')).toHaveValue('3000');
  expect(errors).toEqual([]);
});

test('JPEG 2000 slides open: Aperio 33003 tiles and a .jp2 image', async ({ page }) => {
  const encode = await loadJ2kEncoder();
  const tileErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /Tile .* failed/.test(m.text())) tileErrors.push(m.text());
  });
  const errors = await openPathology(page);
  const pink = () => [236, 190, 214] as [number, number, number];
  // YCbCr JPEG 2000 tiles, decoded by OpenJPEG in the jp2k worker.
  const svs = buildPyramidalOmeTiff({
    width: 1024,
    height: 768,
    levels: 3,
    tileSize: 256,
    layout: 'ifd-chain',
    photometric: 'ycbcr',
    pixel: pink,
    compressionTag: 33003,
    tileCodec: (t, size, spp) => encode(t, size, size, spp),
  });
  await pickFileVia(page, 'Open slide', { name: 'aperio-jp2k.svs', buffer: Buffer.from(svs) });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('aperio-jp2k.svs');
  await expect(meta).toContainText('0.250 µm/px');
  await expect.poll(async () => (await viewerShot(page)).left).toBeGreaterThan(200);
  expect((await viewerShot(page)).teal).toBeLessThan(0.05);

  const jp2 = wrapJp2(encode(samplesOf(640, 480, pink), 640, 480, 3, 2), {
    width: 640,
    height: 480,
    components: 3,
    colourSpace: 16,
    pixelsPerMetre: 2_000_000,
  });
  await pickFileVia(page, 'Open slide', { name: 'image.jp2', buffer: Buffer.from(jp2) });
  await expect(meta).toContainText('image.jp2');
  await expect(meta).toContainText('0.500 µm/px');
  await expect.poll(async () => (await viewerShot(page)).left).toBeGreaterThan(200);
  expect(tileErrors).toEqual([]);
  expect(errors).toEqual([]);
});

test('MRXS slides open from a folder: JPEG camera images and their index', async ({ page }, info) => {
  const errors = await openPathology(page);
  const pink: [number, number, number] = [236, 190, 214];
  const files = buildMrxs({
    imagesX: 4,
    imagesY: 3,
    imageW: 256,
    imageH: 192,
    levels: 3,
    mpp: 0.25,
    pixel: () => pink,
    format: 'JPEG',
    encode: (w, h) => solidJpeg(w, h, pink),
  });
  // The layout a scanner writes: scan/CMU-1.mrxs next to scan/CMU-1/.
  const root = info.outputPath('scan');
  mkdirSync(join(root, 'CMU-1'), { recursive: true });
  writeFileSync(join(root, 'CMU-1.mrxs'), files.mrxs);
  writeFileSync(join(root, 'CMU-1', 'Slidedat.ini'), files.slidedat);
  writeFileSync(join(root, 'CMU-1', 'Index.dat'), files.index);
  writeFileSync(join(root, 'CMU-1', 'Data0000.dat'), files.data);

  // The .mrxs file alone is refused with directions.
  await pickFileVia(page, 'Open slide', { name: 'CMU-1.mrxs', buffer: Buffer.from(files.mrxs) });
  await expect(page.getByRole('alert').first()).toContainText(/only the index file/);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open folder' }).click();
  await (await chooser).setFiles(root);
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('CMU-1.mrxs');
  await expect(meta).toContainText('1,024 × 576 px · 3 levels');
  await expect(meta).toContainText('0.250 µm/px');
  await expect.poll(async () => (await viewerShot(page)).left).toBeGreaterThan(200);
  expect((await viewerShot(page)).teal).toBeLessThan(0.05);
  expect(errors).toEqual([]);
});

test('CZI slides open: Zstandard and JPEG subblocks with a pyramid', async ({ page }) => {
  const errors = await openPathology(page);
  const pink = () => [236, 190, 214];
  const subblocks = [];
  for (let ty = 0; ty < 3; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const raw = cziSamples(256, 256, 3, pink);
      // Zstandard (Zeiss "zstd1" with an empty header) and JPEG, alternating.
      const jpeg = (tx + ty) % 2 === 1;
      subblocks.push({
        x: tx * 256,
        y: ty * 256,
        w: 256,
        h: 256,
        pixelType: 3,
        compression: jpeg ? 1 : 6,
        data: jpeg ? solidJpeg(256, 256, [236, 190, 214]) : new Uint8Array([1, ...zstdCompressSync(raw)]),
        dims: { C: 0, M: ty * 4 + tx },
      });
    }
  }
  subblocks.push({
    x: 0,
    y: 0,
    w: 1024,
    h: 768,
    storedW: 256,
    storedH: 192,
    pixelType: 3,
    compression: 5,
    data: zstdCompressSync(cziSamples(256, 192, 3, pink)),
    dims: { C: 0 },
  });
  const czi = buildCzi({ mpp: 0.345, subblocks });
  await pickFileVia(page, 'Open slide', { name: 'zeiss.czi', buffer: Buffer.from(czi) });
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('zeiss.czi');
  await expect(meta).toContainText('1,024 × 768 px · 2 levels');
  await expect(meta).toContainText('0.345 µm/px');
  await expect.poll(async () => (await viewerShot(page)).left).toBeGreaterThan(200);
  expect((await viewerShot(page)).teal).toBeLessThan(0.05);
  expect(errors).toEqual([]);
});

test.describe('HiDPI', () => {
  test.use({ deviceScaleFactor: 2 });

  test('the overlay canvas is backed by device pixels', async ({ page }) => {
    await openPathology(page);
    await loadExampleKit(page);
    await step(page, 'Run');
    await page.getByRole('button', { name: 'Run on whole slide' }).click();
    await expect
      .poll(async () => (await overlayPixels(page)).green, { timeout: 60_000 })
      .toBeGreaterThan(1000);
    const size = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(
        '[data-testid="pathology-overlay-canvas"]'
      )!;
      return { backing: c.width, css: c.getBoundingClientRect().width };
    });
    expect(size.backing).toBe(Math.round(Math.floor(size.css) * 2));
  });
});

// Optional check against real scanner files (TIAToolBox / OpenSlide test
// slides). Set E2E_WSI_DIR to a folder holding them.
test.describe('real slides', () => {
  const dir = process.env.E2E_WSI_DIR ?? '';
  test.skip(!dir, 'set E2E_WSI_DIR to a folder of real slides to run');

  for (const [file, expected] of [
    ['CMU-1-Small-Region.jpeg.tiff', 'µm/px'],
    ['CMU-1-Small-Region-Pyramid.ome.tif', '0.499 µm/px'],
    ['bioformatspull2759.ndpi', '0.228 µm/px'],
    ['CMU-1-Small-Region.svs', '0.499 µm/px'],
    ['CMU-1-JP2K-33005.svs', '0.499 µm/px'],
    ['Leica-1.scn', 'µm/px'],
  ] as const) {
    test(`${file} opens, is calibrated and every tile decodes`, async ({ page }) => {
      test.skip(!existsSync(join(dir, file)), `${file} not in E2E_WSI_DIR`);
      const tileErrors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && /Tile .* failed/.test(m.text())) tileErrors.push(m.text());
      });
      await openPathology(page);
      await pickPathVia(page, 'Open slide', join(dir, file));
      const meta = page.getByRole('status', { name: 'Slide metadata' });
      await expect(meta).toContainText(file);
      await expect(meta).toContainText(expected);
      await expect(meta).not.toContainText('resolution unknown');
      for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
      await page.waitForTimeout(2500);
      expect(tileErrors).toEqual([]);
      // No YCbCr left unconverted: H&E and dark backgrounds are not teal.
      expect((await viewerShot(page)).teal).toBeLessThan(0.05);
    });
  }

  // #284: the 3-channel fluorescence MRXS of Zenodo record 10966338 (CC BY 4.0;
  // the .mrxs file and its folder 3-channel_jpg80/). It is opened by its folder
  // path: Playwright refuses buffers over 50 MB.
  test('3-channel_jpg80.mrxs lists its three filters and refuses a model that names none', async ({ page }) => {
    const folder = join(dir, '3-channel_jpg80');
    test.skip(!existsSync(folder), '3-channel_jpg80 not in E2E_WSI_DIR');
    test.setTimeout(240_000);
    const errors = await openPathology(page);
    await loadExampleKit(page);
    await page.getByRole('radio', { name: 'Local' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open folder' }).click();
    await (await chooser).setFiles(folder);
    const meta = page.getByRole('status', { name: 'Slide metadata' });
    await expect(meta).toContainText('72,800 × 155,276 px', { timeout: 180_000 });
    await expect(meta).toContainText('3 channels (DAPI 02, FITC 38, TRITC 43) shown together in one colour image');
    await step(page, 'Run');
    await expect(page.getByRole('button', { name: 'Run on whole slide' })).toBeDisabled();
    await expect(page.getByText(/This slide has 3 channels \(DAPI 02, FITC 38, TRITC 43\)\. The model does not say which channel/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  // #283: a DICOM whole-slide image from IDC (CPTAC-COAD, CC BY 4.0: the
  // instance the example slide is cut from; scripts/build_pathology_example.py).
  // Its preamble holds a TIFF header; it must be read as DICOM, not as a TIFF.
  // It is one level, JPEG 2000, 4.0016 µm/px in its header.
  test('a DICOM whole-slide image from IDC opens as DICOM, with its own µm/px', async ({ page }) => {
    const file = join(dir, 'c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm');
    test.skip(!existsSync(file), 'the IDC DICOM instance is not in E2E_WSI_DIR');
    await openPathology(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open slide' }).click();
    await (await chooser).setFiles(file);
    await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText(
      '2,880 × 1,545 px · 1 level · 4.002 µm/px (≈ 2.5× objective, from the slide file)'
    );
    await expect(page.getByTestId('pathology-error')).toHaveCount(0);
  });

  // Whole DICOM whole-slide image series from IDC, as their folders (every
  // instance of the series: the levels and the label, overview or thumbnail
  // images, which are never decoded). CPTAC-COAD series d77f85fb-… (6 files,
  // JPEG 2000 levels, 0.2501 µm/px, CC BY 4.0) and GTEx series 0dd042f4-…
  // (4 files, JPEG baseline levels, 0.4942 µm/px, CC BY 4.0); see
  // tests/fixtures/pathology/dicom-wsi/README.md for how to download them.
  for (const [folder, expected] of [
    ['d77f85fb-b172-4077-90d2-1c48b07c53a8', '46,080 × 24,733 px · 3 levels · 0.250 µm/px (≈ 40× objective, from the slide file)'],
    ['0dd042f4-35ba-43ce-89f6-e1e07dafdab2', '5,975 × 4,743 px · 2 levels · 0.494 µm/px (≈ 20× objective, from the slide file)'],
  ] as const) {
    test(`the DICOM series ${folder.slice(0, 8)} opens from its folder, every tile drawn`, async ({ page }) => {
      test.skip(!existsSync(join(dir, folder)), `${folder} not in E2E_WSI_DIR`);
      const tileErrors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && /Tile .* failed/.test(m.text())) tileErrors.push(m.text());
      });
      await openPathology(page);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Open folder' }).click();
      await (await chooser).setFiles(join(dir, folder));
      const meta = page.getByRole('status', { name: 'Slide metadata' });
      await expect(meta).toContainText(expected, { timeout: 120_000 });
      for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
      await page.waitForTimeout(2500);
      expect(tileErrors).toEqual([]);
      expect((await viewerShot(page)).teal).toBeLessThan(0.05);
      await expect(page.locator('body')).not.toContainText(/GTEX-|C3[LN]-/);
    });
  }

  // MRXS slides (the .mrxs file with its data folder) and CZI files found in
  // the folder. One that cannot be opened must say why.
  const found = dir && existsSync(dir) ? readdirSync(dir) : [];
  for (const file of found.filter((f) => /\.(mrxs|czi)$/i.test(f))) {
    test(`${file} opens or is refused with a reason`, async ({ page }) => {
      const tileErrors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && /Tile .* failed/.test(m.text())) tileErrors.push(m.text());
      });
      await openPathology(page);
      const meta = page.getByRole('status', { name: 'Slide metadata' });
      if (file.toLowerCase().endsWith('.mrxs')) {
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Open folder' }).click();
        await (await chooser).setFiles(join(dir, file.replace(/\.mrxs$/i, '')));
      } else {
        await pickPathVia(page, 'Open slide', join(dir, file));
      }
      await expect(meta.or(page.getByRole('alert').first())).toBeVisible({ timeout: 60_000 });
      if (await page.getByRole('alert').first().isVisible()) {
        await expect(page.getByRole('alert').first()).toContainText(/could not|does not|TAMIAS/);
        return;
      }
      await expect(meta).toContainText('µm/px');
      for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
      await page.waitForTimeout(2500);
      expect(tileErrors).toEqual([]);
    });
  }
});

test.describe('SAM with the real SAM 2.1 Tiny checkpoint', () => {
  test.skip(!process.env.E2E_SAM, 'set E2E_SAM=1 (network access to huggingface.co) to run');
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  if (proxy) test.use({ proxy: { server: proxy, bypass: '127.0.0.1,localhost' } });

  test('region, point and box prompts, keep and export', async ({ page }) => {
    test.setTimeout(600_000);
    const errors = await openPathology(page);
    await loadExampleKit(page);
    await step(page, 'Segment');
    await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
    await expect(page.getByTestId('pathology-sam-model')).toBeVisible({ timeout: 480_000 });
    await expect(page.getByRole('button', { name: 'Text', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Place region' }).click();
    const box = await viewerBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.click(cx, cy);
    await page.getByRole('button', { name: 'Encode region' }).click();
    await expect(page.getByText('region encoded')).toBeVisible({ timeout: 120_000 });

    // Point prompt (Point mode is selected after encoding).
    await expect(page.getByRole('button', { name: 'Point', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.mouse.click(cx, cy);
    await expect(page.getByRole('list', { name: 'SAM prompts' }).getByRole('listitem')).toHaveCount(
      1
    );
    await page.getByRole('button', { name: 'Generate mask' }).click();
    await expect(page.getByTestId('pathology-sam-preview')).toContainText('Predicted IoU', {
      timeout: 60_000,
    });
    await expect.poll(async () => (await overlayPixels(page)).blue).toBeGreaterThan(50);
    await page.getByRole('button', { name: 'Discard' }).click();

    // Box prompt.
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.getByRole('button', { name: 'Box', exact: true }).click();
    await page.mouse.move(cx - 80, cy - 80);
    await page.mouse.down();
    await page.mouse.move(cx + 80, cy + 80, { steps: 8 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Generate mask' }).click();
    await expect(page.getByTestId('pathology-sam-preview')).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Keep mask' }).click();
    await expect.poll(async () => (await overlayPixels(page)).green).toBeGreaterThan(50);

    await step(page, 'Export');
    const files = await saveDownload(
      page,
      () => page.getByRole('button', { name: /SAM mask PNG and JSON/ }).click(),
      2
    );
    const json = files.find((d) => d.suggestedFilename().endsWith('.json'))!;
    const sidecar = JSON.parse((await bytesOf(json)).toString('utf8'));
    expect(sidecar.format).toBe('tamias-pathology-sam-mask');
    expect(sidecar.sam.prompts[0].kind).toBe('box');
    expect(errors).toEqual([]);
  });
});
