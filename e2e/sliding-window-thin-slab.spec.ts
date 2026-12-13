import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * A study with fewer slices than the model's patch (issue #148), in the browser. Both images
 * are real and are opened through the dropzone like any file; the test kit's threshold model
 * runs on them with its 64 × 64 × 64 patch, and the saved mask must be the threshold of the
 * file, voxel for voxel.
 *   - A 40-slice slab of examples/CT_AVM.nii.gz (the head and neck CT of the test kit,
 *     256 × 242 × 154), cut here: 33,596 voxels. Before the fix the app marked 706,754.
 *   - examples/real/chest_ct.nii.gz (a chest CT from the public archive IDC, CC BY 4.0,
 *     256 × 196 × 41), the image the bug was found on: the 89,644 voxels over 150 HU,
 *     776.7 mL. Before the fix: 578,837.
 * The threshold model looks at one voxel at a time, so what the padding holds does not change
 * its mask. A model that averages a 3 × 3 × 3 neighbourhood (tests/fixtures/onnx/box3_mean.onnx)
 * does: on the chest CT it is run with the default padding (the constant 0, as MONAI and
 * nnU-Net pad) and with "padding": "edge" in its manifest, and each saved mask must be the
 * labels of an independent numpy reference, voxel for voxel (by SHA-256).
 */

const FROM = 60;
const SLICES = 40;

/** Slices FROM … FROM + SLICES - 1 of a NIfTI-1 file (uint8, no extensions), with the origin moved to match. */
function slab(file: string): { gz: Buffer; voxels: Uint8Array; dims: [number, number, number]; slope: number; srow: number[][] } {
  const raw = Buffer.from(gunzipSync(readFileSync(file)));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const [nx, ny, nz] = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  expect([nx, ny, nz, v.getInt16(70, true), v.getFloat32(108, true)]).toEqual([256, 242, 154, 2, 352]);
  const per = nx * ny;
  const out = Buffer.concat([raw.subarray(0, 352), raw.subarray(352 + FROM * per, 352 + (FROM + SLICES) * per)]);
  const o = new DataView(out.buffer, out.byteOffset, out.byteLength);
  o.setInt16(46, SLICES, true);
  // sform: each row's offset moves FROM slices along k. qform: the file has no rotation
  // (quaternion 0, 0, 0), so its z offset moves by FROM slice spacings.
  for (let r = 0; r < 3; r++) {
    const at = 280 + 16 * r;
    o.setFloat32(at + 12, o.getFloat32(at + 12, true) + FROM * o.getFloat32(at + 8, true), true);
  }
  expect([256, 260, 264].map((q) => o.getFloat32(q, true))).toEqual([0, 0, 0]);
  o.setFloat32(276, o.getFloat32(276, true) + FROM * o.getFloat32(88, true), true);
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => o.getFloat32(280 + 16 * r + 4 * c, true)));
  return { gz: gzipSync(out), voxels: new Uint8Array(out.subarray(352)), dims: [nx, ny, SLICES], slope: v.getFloat32(112, true), srow };
}

/** Voxels of a saved NIfTI mask (uint8 or int16), and its grid. */
function readMask(bytes: Buffer): { dims: number[]; srow: number[][]; labels: Uint8Array } {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const labels = new Uint8Array(dims[0]! * dims[1]! * dims[2]!);
  for (let i = 0; i < labels.length; i++) labels[i] = datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true);
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  return { dims, srow, labels };
}

test('a 40-slice slab of the real head and neck CT under a 64-slice patch gets the right mask', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await captureSaves(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);

  const source = slab('examples/CT_AVM.nii.gz');
  const study: DropFile = { name: 'CT_AVM_slab40.nii.gz', base64: source.gz.toString('base64') };
  await dropFiles(page.getByTestId('image-dropzone'), [study]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM_slab40.nii.gz', { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 40');
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  // The test kit's model with the file's own voxel size, so nothing is resampled and the
  // output can be compared with the file voxel by voxel. The patch stays 64 × 64 × 64.
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = [0.72, 0.721, 1];
  expect(manifest.inference).toEqual({ type: 'sliding_window', patch: [64, 64, 64], overlap: 0.25 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  await page.getByRole('tab', { name: 'Export' }).click();
  await page.getByRole('button', { name: /Save NIfTI/ }).click();
  const out = readMask(await savedFile(page, /^CT_AVM_slab40_Intensity-Threshold-Test_seg\.nii\.gz$/));
  expect(out.dims).toEqual(source.dims);
  expect(out.srow).toEqual(source.srow);

  // examples/threshold_seg.onnx with its manifest: min-max 0 to 255, label 1 where over 0.5.
  const reference = Uint8Array.from(source.voxels, (stored) => ((stored * source.slope) / 255 > 0.5 ? 1 : 0));
  let marked = 0;
  let expected = 0;
  let mismatches = 0;
  for (let i = 0; i < reference.length; i++) {
    if (out.labels[i]) marked++;
    if (reference[i]) expected++;
    if ((out.labels[i] ? 1 : 0) !== reference[i]) mismatches++;
  }
  expect(expected).toBe(33_596);
  expect(marked).toBe(33_596);
  expect(mismatches).toBe(0);
  // First and last slices too: the padded part of the patch lies past both.
  const per = source.dims[0] * source.dims[1];
  for (const k of [0, SLICES - 1]) {
    const got = out.labels.subarray(k * per, (k + 1) * per);
    const want = reference.subarray(k * per, (k + 1) * per);
    expect(Buffer.from(got).equals(Buffer.from(want)), `slice ${k}`).toBe(true);
    expect(want.some((l) => l === 1), `slice ${k} has marked voxels`).toBe(true);
  }
  expect(errors).toEqual([]);
});

const CHEST = 'examples/real/chest_ct.nii.gz';

test('the real chest CT, 41 slices under a 64-slice patch, gets the 89,644 voxels over 150 HU', async ({ page }) => {
  test.skip(!existsSync(CHEST), `${CHEST} is not in this tree`);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await captureSaves(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);

  const gz = readFileSync(CHEST);
  const raw = gunzipSync(gz);
  const header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [header.getInt16(42, true), header.getInt16(44, true), header.getInt16(46, true)];
  expect([...dims, header.getInt16(70, true), header.getFloat32(108, true)]).toEqual([256, 196, 41, 4, 352]);
  const spacing = [header.getFloat32(80, true), header.getFloat32(84, true), header.getFloat32(88, true)];
  const count = dims[0]! * dims[1]! * dims[2]!;
  const hu = new Int16Array(count);
  for (let i = 0; i < count; i++) hu[i] = header.getInt16(352 + 2 * i, true);

  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: gz.toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41');
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  // The test kit's model on the image's own voxel size with a 150 HU window (level 150,
  // width 100: 0.5 is 150 HU), so the output is the voxels over 150 HU. The manifest keeps
  // its RAS orientation (the file is stored left, posterior, superior) and its 64³ patch.
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = spacing;
  manifest.normalization = { type: 'window', level: 150, width: 100 };
  expect(manifest.inference).toEqual({ type: 'sliding_window', patch: [64, 64, 64], overlap: 0.25 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  await page.getByRole('tab', { name: 'Export' }).click();
  await page.getByRole('button', { name: /Save NIfTI/ }).click();
  const out = readMask(await savedFile(page, /^chest_ct_Intensity-Threshold-Test_seg\.nii\.gz$/));
  expect(out.dims).toEqual(dims);
  let marked = 0;
  let expected = 0;
  let mismatches = 0;
  for (let i = 0; i < count; i++) {
    const want = hu[i]! > 150;
    if (out.labels[i]) marked++;
    if (want) expected++;
    if (!!out.labels[i] !== want) mismatches++;
  }
  expect(expected).toBe(89_644);
  expect(marked).toBe(89_644);
  expect(mismatches).toBe(0);
  expect((marked * spacing[0]! * spacing[1]! * spacing[2]!) / 1000).toBeCloseTo(776.7, 1);
  expect(errors).toEqual([]);
});

const BOX3 = 'tests/fixtures/onnx/box3_mean.onnx';

/**
 * Labels of the reviewer's numpy reference for PR #166 (ref.py + chest_box_ref.py: box3_mean.onnx
 * run by onnxruntime in Python over the same patches), in the file's voxel order: their count and
 * the SHA-256 of the one-byte labels.
 */
for (const { name, padding, marked, hash } of [
  { name: 'the default padding (constant 0)', padding: undefined, marked: 66_425, hash: '26e3ae22aace8f7d0ea076e8880627bf1a7773a32da5f8e3358bafe9e684d01a' },
  { name: '"padding": "edge"', padding: 'edge', marked: 68_739, hash: '98074eaeb6c43fb83f71a3900f369a157fdf3dc5ff9452830a5d1111f7bcac7d' },
]) {
  test(`the real chest CT through a 3 × 3 × 3 mean model with ${name}: the ${marked.toLocaleString('en-US')} voxels of the reference`, async ({ page }) => {
    test.skip(!existsSync(CHEST), `${CHEST} is not in this tree`);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);

    const gz = readFileSync(CHEST);
    const raw = gunzipSync(gz);
    const header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const spacing = [header.getFloat32(80, true), header.getFloat32(84, true), header.getFloat32(88, true)];
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: gz.toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // The chest test's manifest above, for this model: own spacing, RAS, window 150 / 100, patch 64³.
    const model = readFileSync(BOX3);
    const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
    manifest.name = 'Box-Mean-Test';
    manifest.spacing = spacing;
    manifest.normalization = { type: 'window', level: 150, width: 100 };
    manifest.output.labels = { 0: 'background', 1: 'mean_over_half' };
    manifest.sha256 = createHash('sha256').update(model).digest('hex');
    if (padding) manifest.inference.padding = padding;
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, [
      { name: 'box3_mean.onnx', base64: model.toString('base64') },
      { name: 'box3_mean.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('mean_over_half').first()).toBeVisible({ timeout: 120_000 });

    await page.getByRole('tab', { name: 'Export' }).click();
    await page.getByRole('button', { name: /Save NIfTI/ }).click();
    const out = readMask(await savedFile(page, /^chest_ct_Box-Mean-Test_seg\.nii\.gz$/));
    expect(out.dims).toEqual([256, 196, 41]);
    expect(out.labels.reduce((n, l) => n + (l === 1 ? 1 : 0), 0)).toBe(marked);
    expect(createHash('sha256').update(out.labels).digest('hex')).toBe(hash);
    expect(errors).toEqual([]);
  });
}
