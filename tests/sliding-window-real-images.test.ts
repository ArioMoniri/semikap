/**
 * Sliding-window inference on real images with the real ONNX runtime (issue #148), through
 * the same steps as the inference worker: orient, resample and normalise per the manifest,
 * sliding window, back to the image grid, count.
 *
 * Images:
 *   - examples/CT_AVM.nii.gz: a real head and neck CT angiogram (256 × 242 × 154) from
 *     niivue-demo-images. Larger than the 64³ patch on every axis, whole; smaller along z
 *     once cut to a 40-slice slab (real voxels, cut in memory here).
 *   - examples/real/chest_ct.nii.gz: a real chest CT (256 × 196 × 41) from the public archive
 *     IDC, CC BY 4.0 (#147), the image the bug was found on. Should the file be missing from
 *     a tree, its tests are skipped and say so.
 *   - examples/offline/synthetic_ct.nii.gz: the drawn example that ships with the app today
 *     (56 slices). Not a real image; it is here only because its voxel count with the shipped
 *     example model was never pinned and was wrong (54,314 shown, 17,206 right).
 *
 * "Before the fix" is tests/fixtures/sliding-window-before-148.ts, the old code unchanged.
 *
 * The threshold model looks at one voxel at a time, so its counts are the same whatever the
 * padding holds; each is checked with the default (constant 0) and with edge padding. The
 * neighbourhood model tests/fixtures/onnx/box3_mean.onnx (a 3 × 3 × 3 mean, no weights) is not:
 * on the chest CT it is checked against an independent numpy reference for both settings.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { modelInput } from '../src/lib/inference/orientation';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import { labelCounts, resampleNearest } from '../src/lib/inference/postprocess';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { manifestWindowOptions, slidingWindowInference, slidingWindowScores, type PaddingSpec } from '../src/lib/inference/sliding-window';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { slidingWindowBefore148 } from './fixtures/sliding-window-before-148';

const HEAD_NECK = 'examples/CT_AVM.nii.gz';
const CHEST = 'examples/real/chest_ct.nii.gz';
const DRAWN = 'examples/offline/synthetic_ct.nii.gz';
const BOX3 = 'tests/fixtures/onnx/box3_mean.onnx';

type Dims = [number, number, number];
type RawManifest = Record<string, unknown>;

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytes = (a: Float32Array | Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as RawManifest;
const open = (f: string) => readNifti(new Uint8Array(readFileSync(f)));

const sessions = new Map<string, Promise<Ort.InferenceSession>>();
function session(onnxFile: string): Promise<Ort.InferenceSession> {
  let s = sessions.get(onnxFile);
  if (!s) {
    s = (async () => {
      const { ort } = await import('../src/lib/inference/ort-runtime');
      // In Node the runtime cannot fetch its binary; hand it over (the app serves the same file).
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
      return ort.InferenceSession.create(new Uint8Array(readFileSync(onnxFile)), { executionProviders: ['wasm'] });
    })();
    sessions.set(onnxFile, s);
  }
  return s;
}

interface Run {
  /** Grid the model ran on, after orientation and resampling. */
  grid: Dims;
  /** Normalised model input on that grid. */
  input: Float32Array;
  /** Labels on the model grid, now and with the code before the fix. */
  mask: Uint8Array;
  /** Labels with the other padding setting (edge when the manifest says constant, and back). */
  otherMask: Uint8Array;
  before: { mask: Uint8Array; sums: Float32Array; weights: Float32Array };
  sums: Float32Array;
  weights: Float32Array;
  /** Label 1 voxels on the image grid, and their volume. */
  marked: number;
  mL: number;
  markedBefore: number;
  /** SHA-256 of the labels on the image grid, now and with the code before the fix. */
  hash: string;
  hashBefore: string;
}

async function run(vol: ScalarVolume, onnxFile: string, rawManifest: RawManifest): Promise<Run> {
  const manifest = parseManifest({ ...rawManifest, sha256: sha256(new Uint8Array(readFileSync(onnxFile))) });
  if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
  const s = await session(onnxFile);
  const input = modelInput(vol, manifest.orientation ?? 'native');
  const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
  // The options the inference worker passes for this manifest.
  const opts = manifestWindowOptions(manifest.inference);
  const { mask } = await slidingWindowInference(s, pre.data, pre.dims, opts);
  // The same run with the other padding setting: for a per-voxel model, the same labels.
  const other: PaddingSpec = opts.padding.mode === 'edge' ? { mode: 'constant', value: 0 } : { mode: 'edge' };
  const otherMask = (await slidingWindowInference(s, pre.data, pre.dims, { ...opts, padding: other })).mask;
  const { sums, weights } = await slidingWindowScores(s, pre.data, pre.dims, opts);
  const before = await slidingWindowBefore148(s, pre.data, pre.dims, opts);
  const onImage = resampleNearest(mask, pre.dims, input.dims);
  const onImageBefore = resampleNearest(before.mask, pre.dims, input.dims);
  const marked = labelCounts(onImage)[1] ?? 0;
  const voxelMl = (input.spacing[0] * input.spacing[1] * input.spacing[2]) / 1000;
  return {
    grid: pre.dims,
    input: pre.data,
    mask,
    otherMask,
    before,
    sums,
    weights,
    marked,
    mL: marked * voxelMl,
    markedBefore: labelCounts(onImageBefore)[1] ?? 0,
    hash: sha256(onImage),
    hashBefore: sha256(onImageBefore),
  };
}

/** Voxels of the model input over 0.5: what the threshold graph (examples/threshold_seg.onnx) must mark. */
const overHalf = (input: Float32Array) => input.reduce((n, x) => n + (x > 0.5 ? 1 : 0), 0);

/** A manifest that runs a model on the image's own grid: no resampling, the file's voxel order. */
const ownGrid = (raw: RawManifest, vol: ScalarVolume): RawManifest => ({
  ...raw,
  orientation: 'native',
  spacing: modelInput(vol, 'native').spacing,
});

describe('real head and neck CT, larger than the patch on every axis: nothing changed', () => {
  // Counts and hashes recorded with the code before the fix (commit f3c6e6b).
  it.each([
    { model: 'threshold_seg', grid: [184, 174, 154], marked: 147_418, hash: 'c00e7e21589c9e3d867361ce65934aeb90f719fdc72839bf75c5356b6a083606' },
    { model: 'avm_vessel_bandpass', grid: [184, 174, 154], marked: 47_394, hash: '57d821ccf8bcadd74523259fcc1a20c8d735917ab34c42942e8598fb5278af14' },
    { model: 'liver_vessel_band', grid: [184, 174, 154], marked: 104_517, hash: '35fae9489aafca83dc1b0dd6afdc7ee8fc3826b573ea09715c2d05fc2cf98fff' },
  ])('examples/$model with its own manifest: the same class sums, weights and mask, byte for byte', async ({ model, grid, marked, hash }) => {
    const r = await run(await open(HEAD_NECK), `examples/${model}.onnx`, readJson(`examples/${model}.json`));
    expect(r.grid).toEqual(grid);
    expect(bytes(r.sums).equals(bytes(r.before.sums))).toBe(true);
    expect(bytes(r.weights).equals(bytes(r.before.weights))).toBe(true);
    expect(bytes(r.mask).equals(bytes(r.before.mask))).toBe(true);
    expect(r.marked).toBe(marked);
    expect(r.markedBefore).toBe(marked);
    expect(r.hashBefore).toBe(hash);
    expect(r.hash).toBe(hash);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
  }, 240_000);

  it('the threshold model on the file grid marks exactly the voxels over the threshold, as before', async () => {
    // The file's own voxel size and order, as e2e/radiology.spec.ts runs it: 256 × 242 × 154.
    const vol = await open(HEAD_NECK);
    const r = await run(vol, 'examples/threshold_seg.onnx', ownGrid(readJson('examples/threshold_seg.json'), vol));
    expect(r.grid).toEqual([256, 242, 154]);
    expect(bytes(r.mask).equals(bytes(r.before.mask))).toBe(true);
    expect(r.marked).toBe(overHalf(r.input));
    expect(r.marked).toBe(157_535);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
  }, 240_000);
});

describe('real head and neck CT cut to a 40-slice slab: smaller than the patch along z', () => {
  /** Slices 60 to 99 of the volume: the same voxels, the origin moved up by 60 slices. */
  function slab(vol: ScalarVolume, from: number, count: number): ScalarVolume {
    const per = vol.dims[0] * vol.dims[1];
    const affineRas = vol.affineRas.map((row) => [row[0]!, row[1]!, row[2]!, row[3]! + row[2]! * from]);
    return { ...vol, voxels: vol.voxels.slice(from * per, (from + count) * per), dims: [vol.dims[0], vol.dims[1], count], affineRas };
  }

  it('the threshold model marks the 33,596 voxels over the threshold; before the fix it marked 706,754', async () => {
    const vol = slab(await open(HEAD_NECK), 60, 40);
    const r = await run(vol, 'examples/threshold_seg.onnx', ownGrid(readJson('examples/threshold_seg.json'), vol));
    expect(r.grid).toEqual([256, 242, 40]);
    expect(r.marked).toBe(overHalf(r.input));
    expect(r.marked).toBe(33_596);
    expect(r.markedBefore).toBe(706_754);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
    // Label by label, not only the count.
    expect(r.mask.every((label, i) => label === (r.input[i]! > 0.5 ? 1 : 0))).toBe(true);
  }, 240_000);
});

describe.skipIf(!existsSync(DRAWN))('the example that ships with the app (drawn, 112 × 112 × 56) with the shipped example model', () => {
  it('marks the 17,206 voxels over 150 HU (948.5 mL), not the 54,314 it showed before the fix', async () => {
    // examples/offline/threshold_demo.json: the image's own grid, window 150 / 100, patch 64³.
    // The image has 56 slices, 8 fewer than the patch.
    const vol = await open(DRAWN);
    const r = await run(vol, 'examples/threshold_seg.onnx', readJson('examples/offline/threshold_demo.json'));
    expect(r.grid).toEqual([112, 112, 56]);
    const over150 = (vol.voxels as Int16Array).reduce((n, hu) => n + (hu > 150 ? 1 : 0), 0);
    expect(over150).toBe(17_206);
    expect(r.marked).toBe(17_206);
    expect(r.mL).toBeCloseTo(948.5, 1);
    expect(r.mask.every((label, i) => label === (r.input[i]! > 0.5 ? 1 : 0))).toBe(true);
    expect(r.markedBefore).toBe(54_314);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
  }, 240_000);
});

const chestNote = existsSync(CHEST) ? '' : ` [SKIPPED: ${CHEST} is not in this tree]`;
describe.skipIf(!existsSync(CHEST))(`real chest CT (256 × 196 × 41), 41 slices in a 64-slice patch${chestNote}`, () => {
  it('on its own grid with a 150 HU window: the 89,644 voxels over 150 HU, 776.7 mL (578,837 before the fix)', async () => {
    // The shipped example manifest with the image's own spacing and nothing else changed:
    // window 150 / 100, patch 64 × 64 × 64, overlap 0.25.
    const vol = await open(CHEST);
    const r = await run(vol, 'examples/threshold_seg.onnx', ownGrid(readJson('examples/offline/threshold_demo.json'), vol));
    expect(r.grid).toEqual([256, 196, 41]);
    const over150 = (vol.voxels as Int16Array).reduce((n, hu) => n + (hu > 150 ? 1 : 0), 0);
    expect(over150).toBe(89_644);
    expect(r.marked).toBe(89_644);
    expect(r.mL).toBeCloseTo(776.7, 1);
    expect(r.mask.every((label, i) => label === (r.input[i]! > 0.5 ? 1 : 0))).toBe(true);
    expect(r.markedBefore).toBe(578_837);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
  }, 240_000);

  /**
   * A model that looks at a neighbourhood: tests/fixtures/onnx/box3_mean.onnx, label 1 where the
   * 3 × 3 × 3 mean of the input is over 0.5. The manifest is the one of the browser test
   * (e2e/sliding-window-thin-slab.spec.ts): the image's own spacing, RAS, window 150 / 100,
   * patch 64³. Expected: the independent numpy reference of the reviewer of PR #166
   * (ref.py + chest_box_ref.py, the same graph run by onnxruntime in Python), its count and
   * the SHA-256 of its labels on the model grid (RAS, x fastest). Edge and constant 0 differ in
   * 2,314 voxels, all on the first and the last slice.
   */
  it.each([
    { name: 'default padding (constant 0)', padding: undefined, marked: 66_425, hash: 'fc95a56ba1982e5bbdb658bc77e6f6364ce8f65cdc4da416db01e6f693d620bc' },
    { name: 'edge padding', padding: 'edge', marked: 68_739, hash: '50b86e1ae86b5add6ca5925f993cd6b5e3054e5d4ee857efeab9a6a10d8e65d5' },
  ])('a 3 × 3 × 3 mean model with $name: $marked voxels, the labels of the reference', async ({ padding, marked, hash }) => {
    const vol = await open(CHEST);
    const raw = readJson('examples/threshold_seg.json');
    const manifest = parseManifest({
      ...raw,
      name: 'Box-Mean-Test',
      spacing: modelInput(vol, 'native').spacing,
      normalization: { type: 'window', level: 150, width: 100 },
      inference: { ...(raw.inference as RawManifest), ...(padding ? { padding } : {}) },
      sha256: sha256(new Uint8Array(readFileSync(BOX3))),
    });
    if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
    const input = modelInput(vol, manifest.orientation);
    const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
    expect(pre.dims).toEqual([256, 196, 41]);
    const { mask } = await slidingWindowInference(await session(BOX3), pre.data, pre.dims, manifestWindowOptions(manifest.inference));
    expect(labelCounts(mask)[1]).toBe(marked);
    expect(sha256(mask)).toBe(hash);
  }, 240_000);

  it('with the unchanged 1 mm manifest (205 slices after resampling): 108,414 voxels, 939.4 mL, as before the fix', async () => {
    const r = await run(await open(CHEST), 'examples/threshold_seg.onnx', readJson('examples/threshold_seg.json'));
    expect(r.grid).toEqual([337, 258, 205]);
    expect(bytes(r.mask).equals(bytes(r.before.mask))).toBe(true);
    expect(r.marked).toBe(108_414);
    expect(r.markedBefore).toBe(108_414);
    expect(bytes(r.otherMask).equals(bytes(r.mask))).toBe(true);
    expect(r.mL).toBeCloseTo(939.4, 1);
  }, 240_000);
});
