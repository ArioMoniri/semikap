import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * A study with fewer slices than the model's patch (issue #148), in the browser.
 *
 * The image is real: a 40-slice slab of examples/CT_AVM.nii.gz (the head and neck CT of the
 * test kit, 256 × 242 × 154), cut here and opened through the dropzone like any file. The
 * test kit's threshold model runs on it with a 64 × 64 × 64 patch, 24 slices deeper than the
 * slab. The saved mask must be the threshold of the file, voxel for voxel: 33,596 voxels.
 * Before the fix the app marked 706,754 here.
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

test('a study with fewer slices than the model patch gets the right mask', async ({ page }) => {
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
