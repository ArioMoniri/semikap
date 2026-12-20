/**
 * An image whose background has no value (NaN), as SPM, AFNI and skull-stripping tools write
 * it (#218), runs through the app's own inference worker with the real ONNX runtime (WASM, in
 * Node): the worker every radiology run goes through (Review's single run, the Batch tool,
 * Evaluate's Run on images, pre-labelling).
 *
 * The image: examples/real/chest_ct.nii.gz, a real chest CT from the public archive IDC
 * (CC BY 4.0, 256 × 196 × 41), with every voxel outside the body set to NaN, as a body- or
 * skull-stripping tool writes it. The body mask is the CT's own: on each slice, the air
 * (under -500 HU) reached from the edge of the slice is outside; the lungs, enclosed by the
 * chest wall, stay inside. No voxel is drawn.
 *
 * Expected, worked out here from the image alone:
 *   - with a fixed normalisation (window, min-max), the mask is the mask of the same image
 *     with 0 in place of NaN, voxel for voxel, also through resampling and reorienting;
 *   - with the volume's own z-score, mean and spread are over the body only;
 *   - the result says how many voxels had no value;
 *   - the unchanged CT gives the labels pinned by the independent numpy reference of
 *     tests/sliding-window-real-images.test.ts (parity: finite images are not changed).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';
import type { ModelManifest } from '../src/types';

const exposed: { api: InferenceApi | null } = { api: null };
const created = { n: 0 };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
}));
// The worker's session: the real ONNX runtime, with its binary handed over (Node cannot fetch it).
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    created.n++;
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return { session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), provider: 'wasm', attempted: ['wasm'] };
  },
}));

const { parseManifest } = await import('../src/lib/inference/manifest');
const { modelInput } = await import('../src/lib/inference/orientation');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { infiniteImageMessage, mostlyNoValueMessage, noValueWarning } = await import('../src/lib/inference/non-finite');
const { buildReproducibilityBundle } = await import('../src/lib/export/repro');
const { outsideBody } = await import('../e2e/fixtures/nan-background');

const CHEST = 'examples/real/chest_ct.nii.gz';
const BOX3 = 'tests/fixtures/onnx/box3_mean.onnx';
const THRESHOLD = 'examples/threshold_seg.onnx';

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const ones = (m: Uint8Array) => m.reduce((n, v) => n + (v === 1 ? 1 : 0), 0);
const thresholdRaw = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;

const chest = await readNifti(new Uint8Array(readFileSync(CHEST)));
const [nx, ny] = chest.dims;
const hu = Float32Array.from(chest.voxels as ArrayLike<number>);

const outside = outsideBody(hu, chest.dims);
const noValue = ones(outside);
const withNaN = hu.map((x, i) => (outside[i] ? NaN : x));
const withZero = hu.map((x, i) => (outside[i] ? 0 : x));

function model(onnxFile: string, over: Record<string, unknown>): { bytes: Uint8Array; manifest: ModelManifest } {
  const bytes = new Uint8Array(readFileSync(onnxFile));
  return { bytes, manifest: parseManifest({ ...thresholdRaw, ...over, sha256: sha256(bytes) }) };
}

/** As Review › Run hands the image to the worker: in the model's orientation, then `run`. */
async function run(voxels: Float32Array, m: { bytes: Uint8Array; manifest: ModelManifest }) {
  const input = modelInput({ voxels, dims: chest.dims, affineRas: chest.affineRas }, m.manifest.orientation ?? 'native');
  return exposed.api!.run(
    {
      voxels: input.voxels as InferenceInputs['voxels'],
      dims: input.dims,
      spacing: input.spacing,
      origin: input.origin,
      modelBytes: m.bytes as InferenceInputs['modelBytes'],
      manifest: m.manifest,
    },
    () => {}
  );
}

const ownSpacing = () => modelInput(chest, 'native').spacing;

beforeAll(async () => {
  await import('../src/workers/inference.worker');
});

describe('the real chest CT with NaN outside the body (#218)', () => {
  it('the body mask is the CT’s own: some voxels outside, most inside', () => {
    expect(chest.dims).toEqual([256, 196, 41]);
    // Stated so the counts below can be checked against the image.
    expect(noValue).toBeGreaterThan(0.1 * hu.length);
    expect(noValue).toBeLessThan(0.9 * hu.length);
  });

  it('a 3 × 3 × 3 mean model (window 150 / 100): the finite CT gives the reference labels, unchanged', async () => {
    const m = model(BOX3, { name: 'Box-Mean-Test', spacing: ownSpacing(), normalization: { type: 'window', level: 150, width: 100 } });
    const r = await run(hu, m);
    // tests/sliding-window-real-images.test.ts: the independent numpy reference.
    expect(ones(r.mask)).toBe(66_425);
    expect(sha256(r.mask)).toBe('fc95a56ba1982e5bbdb658bc77e6f6364ce8f65cdc4da416db01e6f693d620bc');
    expect('noValueVoxels' in r).toBe(false);
  }, 240_000);

  it('the same model on the image with NaN runs, says how many voxels, and gives the mask of the image with 0 in their place', async () => {
    const m = model(BOX3, { name: 'Box-Mean-Test', spacing: ownSpacing(), normalization: { type: 'window', level: 150, width: 100 } });
    const before = created.n;
    const nan = await run(withNaN, m);
    expect(created.n).toBe(before + 1);
    const zero = await run(withZero, m);
    expect(nan.noValueVoxels).toBe(noValue);
    expect('noValueVoxels' in zero).toBe(false);
    expect(noValueWarning(nan.noValueVoxels!)).toBe(`${noValue.toLocaleString('en-US')} voxels had no value (NaN) and were treated as background.`);
    expect(Buffer.from(nan.mask).equals(Buffer.from(zero.mask))).toBe(true);
    expect(ones(nan.mask)).toBeGreaterThan(0);
    expect(nan.labelCounts).toEqual(zero.labelCounts);
  }, 240_000);

  it('the run details (reproducibility bundle) keep the count; a finite run has none', async () => {
    const m = model(THRESHOLD, {});
    const bundle = async (voxels: Float32Array) =>
      buildReproducibilityBundle({
        inputFileName: 'chest_ct.nii.gz',
        inputBytes: new Uint8Array(readFileSync(CHEST)) as InferenceInputs['modelBytes'],
        modelManifest: m.manifest,
        modelBytes: m.bytes as InferenceInputs['modelBytes'],
        result: await run(voxels, m),
        provider: 'wasm',
        attempted: ['wasm'],
        startedAt: '2026-12-20T00:00:00Z',
        appVersion: 'test',
      });
    expect((await bundle(withNaN)).result.noValueVoxels).toBe(noValue);
    expect((await bundle(hu)).result).not.toHaveProperty('noValueVoxels');
  }, 240_000);

  it('resampled to 1 mm and reoriented (the shipped threshold manifest): the same mask as with 0 in place of NaN', async () => {
    const m = model(THRESHOLD, {});
    const full = await run(hu, m);
    // tests/sliding-window-real-images.test.ts: 108,414 voxels on the finite CT.
    expect(full.labelCounts[1]).toBe(108_414);
    const nan = await run(withNaN, m);
    const zero = await run(withZero, m);
    expect(nan.noValueVoxels).toBe(noValue);
    expect(Buffer.from(nan.mask).equals(Buffer.from(zero.mask))).toBe(true);
  }, 240_000);

  it('the volume’s own z-score: mean and spread over the body only', async () => {
    const m = model(THRESHOLD, { name: 'ZScore-Test', orientation: 'native', spacing: ownSpacing(), normalization: { type: 'zscore_volume' } });
    const nan = await run(withNaN, m);
    expect(nan.noValueVoxels).toBe(noValue);
    // Worked out here: mean and population spread of the body's HU; label 1 where the z-score is over 0.5.
    let sum = 0;
    let n = 0;
    hu.forEach((x, i) => {
      if (!outside[i]) {
        sum += x;
        n++;
      }
    });
    const mean = sum / n;
    let ss = 0;
    hu.forEach((x, i) => {
      if (!outside[i]) ss += (x - mean) ** 2;
    });
    const sd = Math.sqrt(ss / n);
    const expected = Uint8Array.from(withZero, (x) => (Math.fround((Math.fround(x) - mean) / sd) > 0.5 ? 1 : 0));
    const differ = nan.mask.reduce((d, v, i) => d + (v !== expected[i] ? 1 : 0), 0);
    expect(differ).toBe(0);
    expect(ones(nan.mask)).toBeGreaterThan(0);
    // With 0 in place of NaN the air counts in the statistics, and the mask is another.
    const zero = await run(withZero, m);
    expect(Buffer.from(nan.mask).equals(Buffer.from(zero.mask))).toBe(false);
  }, 240_000);

  it.each([Infinity, -Infinity])('%s in the real image is still refused, before the model is loaded', async (bad) => {
    const m = model(THRESHOLD, {});
    const img = withNaN.slice();
    img[nx * ny * 20 + ny / 2 * nx + nx / 2] = bad;
    const before = created.n;
    await expect(run(img, m)).rejects.toThrow(infiniteImageMessage(1));
    expect(created.n).toBe(before);
  });

  it('more than 90 % NaN is refused, before the model is loaded', async () => {
    const m = model(THRESHOLD, {});
    // Only the first 4 slices keep their values (4 of 41, under 10 %).
    const img = hu.map((x, i) => (i < 4 * nx * ny ? x : NaN));
    const before = created.n;
    await expect(run(img, m)).rejects.toThrow(mostlyNoValueMessage(37 * nx * ny, hu.length));
    expect(created.n).toBe(before);
  });
});
