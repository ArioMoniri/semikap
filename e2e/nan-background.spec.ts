import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer } from './fixtures/ohif';
import { outsideBody } from './fixtures/nan-background';

/**
 * An image whose background has no value (NaN), as body- and skull-stripping tools write it
 * (#218), in Review in the browser: it opens, the model runs, the Run panel says how many
 * voxels had no value, the saved mask is the threshold of the image with the lowest value in their place, and
 * the run details keep the count.
 *
 * The image: examples/real/chest_ct.nii.gz (a chest CT from the public archive IDC, CC BY 4.0,
 * 256 × 196 × 41) written as float32 with every voxel outside the body set to NaN. The body
 * mask is the CT's own (e2e/fixtures/nan-background.ts): on each slice, the air reached from
 * the slice's edge. Nothing is drawn.
 */

const CHEST = 'examples/real/chest_ct.nii.gz';

test('the real chest CT with NaN outside the body runs in Review, with the warning and the count', async ({ page }) => {
  test.skip(!existsSync(CHEST), `${CHEST} is not in this tree`);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await captureSaves(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);

  const raw = gunzipSync(readFileSync(CHEST));
  const header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [header.getInt16(42, true), header.getInt16(44, true), header.getInt16(46, true)] as [number, number, number];
  expect([...dims, header.getInt16(70, true), header.getFloat32(108, true)]).toEqual([256, 196, 41, 4, 352]);
  const spacing = [header.getFloat32(80, true), header.getFloat32(84, true), header.getFloat32(88, true)];
  const slope = header.getFloat32(112, true) || 1;
  const inter = header.getFloat32(116, true);
  const count = dims[0] * dims[1] * dims[2];
  const hu = new Float32Array(count);
  for (let i = 0; i < count; i++) hu[i] = header.getInt16(352 + 2 * i, true) * slope + inter;
  const outside = outsideBody(hu, dims);
  const noValue = outside.reduce((s, x) => s + x, 0);
  expect(noValue).toBeGreaterThan(0.1 * count);

  // Float32, the header kept, NaN outside the body.
  const head = Buffer.from(raw.subarray(0, 352));
  const h = new DataView(head.buffer, head.byteOffset, 352);
  h.setInt16(70, 16, true);
  h.setInt16(72, 32, true);
  h.setFloat32(112, 1, true);
  h.setFloat32(116, 0, true);
  const body = Float32Array.from(hu, (x, i) => (outside[i] ? NaN : x));
  const gz = gzipSync(Buffer.concat([head, Buffer.from(body.buffer)]));

  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_nan.nii.gz', base64: gz.toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_nan.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  // The test kit's model on the image's own voxel size with a 150 HU window: the voxels over 150 HU.
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = spacing;
  manifest.normalization = { type: 'window', level: 150, width: 100 };
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
  const warning = `${noValue.toLocaleString('en-US')} voxels had no value (NaN) and were filled with the image's lowest value, as background.`;
  // On the result (Review opens Export after a run), and in the Run panel.
  await page.getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('note').filter({ hasText: 'had no value (NaN)' })).toHaveText(warning);
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(page.getByRole('note').filter({ hasText: 'had no value (NaN)' })).toHaveText(warning);

  await page.getByRole('tab', { name: 'Export' }).click();
  await page.getByRole('button', { name: /Save NIfTI/ }).click();
  const saved = await savedFile(page, /^chest_nan_Intensity-Threshold-Test_seg\.nii\.gz$/);
  const m = saved[0] === 0x1f && saved[1] === 0x8b ? gunzipSync(saved) : saved;
  const mv = new DataView(m.buffer, m.byteOffset, m.byteLength);
  const off = mv.getFloat32(108, true);
  const datatype = mv.getInt16(70, true);
  let mismatches = 0;
  let marked = 0;
  for (let i = 0; i < count; i++) {
    const label = datatype === 2 ? mv.getUint8(off + i) : mv.getInt16(off + 2 * i, true);
    // NaN filled with the image's lowest value (air): over 150 HU inside the body, never outside.
    const want = !outside[i] && hu[i]! > 150;
    if (label) marked++;
    if (!!label !== want) mismatches++;
  }
  expect(marked).toBeGreaterThan(0);
  expect(mismatches).toBe(0);

  await page.getByRole('button', { name: 'Save run details (JSON)' }).click();
  const details = JSON.parse((await savedFile(page, /__repro\.json$/)).toString('utf8')) as { result: { noValueVoxels?: number } };
  expect(details.result.noValueVoxels).toBe(noValue);
  expect(errors).toEqual([]);
});

/** The chest CT as float32 with NaN outside the body, gzipped, and how many voxels that is. */
function chestWithNaN(): { gz: Buffer; noValue: number } {
  const raw = gunzipSync(readFileSync(CHEST));
  const header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [header.getInt16(42, true), header.getInt16(44, true), header.getInt16(46, true)] as [number, number, number];
  const slope = header.getFloat32(112, true) || 1;
  const inter = header.getFloat32(116, true);
  const count = dims[0] * dims[1] * dims[2];
  const hu = new Float32Array(count);
  for (let i = 0; i < count; i++) hu[i] = header.getInt16(352 + 2 * i, true) * slope + inter;
  const outside = outsideBody(hu, dims);
  const head = Buffer.from(raw.subarray(0, 352));
  const h = new DataView(head.buffer, head.byteOffset, 352);
  h.setInt16(70, 16, true);
  h.setInt16(72, 32, true);
  h.setFloat32(112, 1, true);
  h.setFloat32(116, 0, true);
  const body = Float32Array.from(hu, (x, i) => (outside[i] ? NaN : x));
  return { gz: gzipSync(Buffer.concat([head, Buffer.from(body.buffer)])), noValue: outside.reduce((s, x) => s + x, 0) };
}

/** Window width and level of the active viewport. */
function windowLevel(frame: Frame): Promise<{ width: number; level: number }> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    // cornerstone keeps a window as the range [level - (width - 1) / 2, level + (width - 1) / 2].
    const { lower, upper } = vp.getProperties().voiRange;
    return { width: Math.round(upper - lower + 1), level: Math.round((upper + lower) / 2) };
  }).catch(() => ({ width: 0, level: 0 }));
}

/** Near-white pixels in the largest viewport canvas (bone at W400/L40; never air). */
function whitePixels(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    let best = 0;
    let white = 0;
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      if (c.width * c.height <= best) continue;
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 600) n++;
      best = c.width * c.height;
      white = n;
    }
    return white;
  });
}

async function openAndCountWhite(page: Page, name: string, base64: string): Promise<number> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ name, base64 }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(name, { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  // The series opens at the soft-tissue window, W400/L40.
  await expect.poll(() => windowLevel(frame), { timeout: 30_000 }).toEqual({ width: 400, level: 40 });
  // Let the first slice settle: two equal counts in a row.
  let last = -1;
  await expect.poll(async () => {
    const n = await whitePixels(frame);
    const same = n === last;
    last = n;
    return same;
  }, { timeout: 30_000, intervals: [500] }).toBe(true);
  return last;
}

test('NaN outside the body is drawn as the background, not white (#233)', async ({ browser }) => {
  test.skip(!existsSync(CHEST), `${CHEST} is not in this tree`);
  const { gz, noValue } = chestWithNaN();
  const errors: string[] = [];
  // Each image in a page of its own: a fresh viewer, nothing kept from the other.
  const count = async (name: string, base64: string) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const n = await openAndCountWhite(page, name, base64);
    await context.close();
    return n;
  };
  // The same CT as it comes: air outside the body, drawn black. Its white is bone.
  const asIs = await count('chest_ct.nii.gz', readFileSync(CHEST).toString('base64'));
  const withNaN = await count('chest_nan.nii.gz', gz.toString('base64'));
  expect(asIs).toBeGreaterThan(0);
  // NaN drawn white would add the whole area outside the body (over a tenth of the image).
  expect(noValue).toBeGreaterThan(0);
  expect(withNaN).toBeLessThanOrEqual(Math.ceil(asIs * 1.05) + 50);
  expect(errors).toEqual([]);
});
