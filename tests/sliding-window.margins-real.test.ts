/**
 * The margin option of the sliding window (#135) on a real CT with the real ONNX runtime:
 * examples/real/chest_ct.nii.gz (a real chest CT from the public archive IDC, CC BY 4.0,
 * 256 × 196 × 41, so two tiles along z)
 * with the example model the app ships (examples/threshold_seg.onnx with
 * examples/offline/threshold_demo_chest.json: window 150 / 100 HU, patch 64 × 64 × 32).
 *
 *  - Option off: the mask is the same bytes as before the option existed. The SHA-256 below
 *    was taken with the code of the base branch (claude/modest-meitner-wf8k6h at 27d572e),
 *    before any change of #135.
 *  - Option on: the same mask, and the margins the threshold graph must give. It outputs
 *    (0.5 - x, x - 0.5) for a normalised input x, so a voxel it marks (x > 0.5) has margin
 *    2x - 1, worked out here from the model input without the app's blending.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { modelInput } from '../src/lib/inference/orientation';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { manifestWindowOptions, slidingWindowInference, sliceMarginMean } from '../src/lib/inference/sliding-window';
import { readNifti } from '../src/lib/ohif/volume-readers';

const CHEST = 'examples/real/chest_ct.nii.gz';
const ONNX = 'examples/threshold_seg.onnx';
const MANIFEST = 'examples/offline/threshold_demo_chest.json';
/** SHA-256 of the model-grid mask, taken on the base branch before #135. */
const MASK_SHA256_BEFORE = '117eb1074dcb15b603c54c3d68f0c27aa565a95d845f374259e2c92c30336d91';

// Seconds alone; the margin is for a loaded machine.
vi.setConfig({ testTimeout: 120_000 });

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function setup() {
  const { ort } = await import('../src/lib/inference/ort-runtime');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
  const onnx = new Uint8Array(readFileSync(ONNX));
  const session = await ort.InferenceSession.create(onnx, { executionProviders: ['wasm'] });
  const manifest = parseManifest({ ...(JSON.parse(readFileSync(MANIFEST, 'utf8')) as object), sha256: sha256(onnx) });
  if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
  const vol = await readNifti(new Uint8Array(readFileSync(CHEST)));
  const input = modelInput(vol, manifest.orientation ?? 'native');
  const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
  return { session, pre, opts: manifestWindowOptions(manifest.inference) };
}

describe('margin option on the real chest CT', () => {
  it('off: the mask is the same bytes as before the option existed; on: the same mask and the margins of the threshold graph', async () => {
    const { session, pre, opts } = await setup();
    const off = await slidingWindowInference(session, pre.data, pre.dims, opts);
    expect(sha256(off.mask)).toBe(MASK_SHA256_BEFORE);
    expect('margins' in off).toBe(false);

    const on = await slidingWindowInference(session, pre.data, pre.dims, { ...opts, margins: true });
    expect(Buffer.from(on.mask).equals(Buffer.from(off.mask))).toBe(true);
    const m = on.margins!;
    expect(m.numClasses).toBe(2);
    const [X, Y, Z] = pre.dims;
    expect(m.slices).toBe(Z);
    let marked = 0;
    for (let z = 0; z < Z; z++) {
      let sum = 0;
      let n = 0;
      for (let i = z * X * Y; i < (z + 1) * X * Y; i++) {
        const x = pre.data[i]!;
        if (x > 0.5) {
          sum += 2 * x - 1;
          n++;
        }
      }
      marked += n;
      expect(m.count[z * 2 + 1], `slice ${z}`).toBe(n);
      if (n === 0) expect(sliceMarginMean(m, z)).toBeNull();
      else expect(sliceMarginMean(m, z)!, `slice ${z}`).toBeCloseTo(sum / n, 4);
    }
    // A real scan: bone and contrast over 150 HU on most slices.
    expect(marked).toBeGreaterThan(10_000);
  });
});
