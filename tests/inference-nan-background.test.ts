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
 *   - with every normalisation (window, min-max, fixed z-score, the volume's own z-score with
 *     and without clipping), on the image's own grid and resampled and reoriented, the mask is
 *     the mask of the same image with NaN replaced by its lowest finite value, byte for byte;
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
/** The image's lowest finite value: what the worker fills NaN with (air, about -1000 HU, on this CT). */
const lowest = withNaN.reduce((m, x) => (x < m ? x : m), Infinity);
const withLowest = hu.map((x, i) => (outside[i] ? lowest : x));

function model(onnxFile: string, over: Record<string, unknown>): { bytes: Uint8Array; manifest: ModelManifest } {
  const bytes = new Uint8Array(readFileSync(onnxFile));
  return { bytes, manifest: parseManifest({ ...thresholdRaw, ...over, sha256: sha256(bytes) }) };
}

/** As Review › Run hands the image to the worker: in the model's orientation, then `run`. */
async function run(voxels: Float32Array, m: { bytes: Uint8Array; manifest: ModelManifest }) {
  // The worker gets its own copy (structured clone) and may fill it in place: hand it one here too.
  const input = modelInput({ voxels: voxels.slice(), dims: chest.dims, affineRas: chest.affineRas }, m.manifest.orientation ?? 'native');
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

  it('the same model on the image with NaN runs, says how many voxels, and gives the mask of the image filled with its lowest value', async () => {
    expect(lowest).toBeLessThan(-900);
    const m = model(BOX3, { name: 'Box-Mean-Test', spacing: ownSpacing(), normalization: { type: 'window', level: 150, width: 100 } });
    const before = created.n;
    const nan = await run(withNaN, m);
    expect(created.n).toBe(before + 1);
    const filled = await run(withLowest, m);
    expect(nan.noValueVoxels).toBe(noValue);
    expect('noValueVoxels' in filled).toBe(false);
    expect(noValueWarning(nan.noValueVoxels!)).toBe(
      `${noValue.toLocaleString('en-US')} voxels had no value (NaN) and were filled with the image's lowest value, as background.`
    );
    expect(Buffer.from(nan.mask).equals(Buffer.from(filled.mask))).toBe(true);
    expect(ones(nan.mask)).toBeGreaterThan(0);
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

  it('the shipped threshold manifest on the finite CT: 108,414 voxels, as before', async () => {
    // tests/sliding-window-real-images.test.ts: 108,414 voxels.
    expect((await run(hu, model(THRESHOLD, {}))).labelCounts[1]).toBe(108_414);
  }, 240_000);

  // Every normalisation, on the image's own grid and resampled to 1 mm and reoriented to RAS:
  // the mask of the image with NaN is the mask of the same image with NaN replaced by its lowest value.
  const norms = [
    ['window 150 / 100', { type: 'window', level: 150, width: 100 }],
    ['min-max -1000 to 1000', { type: 'minmax', min: -1000, max: 1000 }],
    ['fixed z-score', { type: 'zscore', mean: -300, std: 500 }],
    ['the volume’s own z-score', { type: 'zscore_volume' }],
    ['the volume’s own z-score, clipped', { type: 'zscore_volume', clip: [-1000, 1000] }],
  ] as const;
  const grids = [
    ['own grid', () => ({ orientation: 'native', spacing: ownSpacing() })],
    ['resampled to 1 mm, RAS', () => ({ orientation: 'RAS', spacing: [1, 1, 1] })],
  ] as const;
  it.each(norms.flatMap(([n, norm]) => grids.map(([g, grid]) => [n, g, norm, grid] as const)))(
    '%s, %s: the same mask as the image filled with its lowest value, byte for byte',
    async (_n, _g, normalization, grid) => {
      const m = model(THRESHOLD, { name: 'Fill-Test', ...grid(), normalization });
      const nan = await run(withNaN, m);
      const filled = await run(withLowest, m);
      expect(nan.noValueVoxels).toBe(noValue);
      expect(Buffer.from(nan.mask).equals(Buffer.from(filled.mask))).toBe(true);
      // Not trivially empty or full.
      const marked = ones(nan.mask);
      expect(marked).toBeGreaterThan(0);
      expect(marked).toBeLessThan(nan.mask.length);
    },
    240_000
  );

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
    await expect(run(img, m)).rejects.toThrow(mostlyNoValueMessage(37 * nx * ny));
    expect(created.n).toBe(before);
  });
});
