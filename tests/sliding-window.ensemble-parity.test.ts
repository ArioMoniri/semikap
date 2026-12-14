/**
 * Ensembles and mirror test-time augmentation on real images with real ONNX models
 * (issue #192, slice S8).
 *
 * Models: tests/fixtures/onnx/ens_fold0..2.onnx, three "folds" of one small 3-D network with
 * fixed random, non-symmetric kernels (tests/fixtures/onnx/make_ensemble_fixtures.py; nothing is
 * trained). Images: crops of examples/real/chest_ct.nii.gz (a real chest CT, IDC, CC BY 4.0)
 * and examples/CT_AVM.nii.gz (a real head and neck CT angiogram, niivue-demo-images), their
 * stored values divided by 1000.
 *
 * Three references:
 *   1. v0.16.2's own code (tests/fixtures/sliding-window-ensemble-v0162.ts, unchanged): the masks
 *      must be the same, byte for byte, for logit-mean and softmax-mean, with and without TTA;
 *   2. an independent computation in Python with onnxruntime (tests/fixtures/onnx/
 *      ensemble_reference.json), the way nnUNetv2_predict combines folds and mirrors, for one
 *      patch: the averaged outputs must agree within MAX_DIFF;
 *   3. nnUNetv2_predict ensembles folds by averaging each fold's own blended prediction: the
 *      logit-mean ensemble's blended scores must equal the mean of the folds' blended scores.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import {
  preloadedMembers,
  sequentialMembers,
  slidingWindowEnsembleInference,
  slidingWindowEnsembleScores,
  slidingWindowScores,
} from '../src/lib/inference/sliding-window';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { preloadedMembersV0162, slidingWindowEnsembleV0162 } from './fixtures/sliding-window-ensemble-v0162';

const CHEST = 'examples/real/chest_ct.nii.gz';
const HEAD_NECK = 'examples/CT_AVM.nii.gz';
const FOLDS = [0, 1, 2].map((i) => `tests/fixtures/onnx/ens_fold${i}.onnx`);
const REF = JSON.parse(readFileSync('tests/fixtures/onnx/ensemble_reference.json', 'utf8')) as {
  crop: Record<'x' | 'y' | 'z', [number, number]>;
  dims: [number, number, number];
  classes: number;
  inputSha256: string;
  logitMeanMirror: string;
  softmaxMeanMirror: string;
  logitMeanPlain: string;
};
/** Largest difference allowed against the Python reference (float32 sums in another order). */
const MAX_DIFF = 1e-5;

type Dims = [number, number, number];
const sha256 = (a: Float32Array | Uint8Array) => createHash('sha256').update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest('hex');
const f32 = (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};

let sessions: Ort.InferenceSession[] = [];
let createFold: (i: number) => Promise<Ort.InferenceSession>;

beforeAll(async () => {
  const { ort } = await import('../src/lib/inference/ort-runtime');
  // In Node the runtime cannot fetch its binary; hand it over (the app serves the same file).
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
  createFold = (i) => ort.InferenceSession.create(new Uint8Array(readFileSync(FOLDS[i]!)), { executionProviders: ['wasm'] });
  sessions = await Promise.all(FOLDS.map((_, i) => createFold(i)));
});

/** A crop of a real image, x fastest, its stored values / 1000 (float64 division, then float32). */
function crop(vol: ScalarVolume, [x0, nx]: [number, number], [y0, ny]: [number, number], [z0, nz]: [number, number]) {
  const [X, Y] = vol.dims;
  const out = new Float32Array(nx * ny * nz);
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) out[x + nx * (y + ny * z)] = vol.voxels[x0 + x + X * (y0 + y + Y * (z0 + z))]! / 1000;
  return { data: out, dims: [nx, ny, nz] as Dims };
}

const open = async (f: string) => readNifti(new Uint8Array(readFileSync(f)));

const CONFIGS = [
  { aggregation: 'logit-mean', tta: 'mirror' },
  { aggregation: 'softmax-mean', tta: 'mirror' },
  { aggregation: 'logit-mean', tta: null },
] as const;

describe('ensemble on real CT crops: the same masks as v0.16.2, byte for byte', () => {
  const patch: Dims = [16, 16, 8];
  it.each([
    { image: CHEST, x: [96, 40], y: [80, 32], z: [10, 16] },
    { image: HEAD_NECK, x: [100, 40], y: [90, 32], z: [60, 16] },
  ] as const)('$image', async ({ image, x, y, z }) => {
    const { data, dims } = crop(await open(image), x, y, z);
    const masks: Uint8Array[] = [];
    for (const cfg of CONFIGS) {
      const opts = { patch, overlap: 0.5, aggregation: cfg.aggregation, tta: cfg.tta };
      const now = await slidingWindowEnsembleInference(preloadedMembers(sessions), data, dims, opts);
      const then = await slidingWindowEnsembleV0162(preloadedMembersV0162(sessions), data, dims, opts);
      expect(now.numClasses).toBe(3);
      expect(sha256(now.mask), `${cfg.aggregation} ${cfg.tta ?? 'no TTA'}`).toBe(sha256(then.mask));
      masks.push(now.mask);
    }
    // The kernels are not symmetric: mirror TTA must change the labels of some voxels.
    const changed = masks[0]!.reduce((n, v, i) => n + (v !== masks[2]![i] ? 1 : 0), 0);
    expect(changed).toBeGreaterThan(0);
    // And more than one label appears, so the comparison is not of a uniform mask.
    expect(new Set(masks[0]).size).toBeGreaterThanOrEqual(2);
  });

  it('members created one at a time per patch give the same bytes as preloaded members', async () => {
    const { data, dims } = crop(await open(CHEST), [96, 24], [80, 24], [10, 12]);
    const opts = { patch, overlap: 0.5, aggregation: 'logit-mean', tta: 'mirror' } as const;
    const pre = await slidingWindowEnsembleScores(preloadedMembers(sessions), data, dims, opts);
    const seq = await slidingWindowEnsembleScores(sequentialMembers(FOLDS.length, createFold), data, dims, opts);
    expect(sha256(seq.sums)).toBe(sha256(pre.sums));
    expect(sha256(seq.weights)).toBe(sha256(pre.weights));
  });
});

describe('one patch against the Python reference (onnxruntime, nnUNetv2_predict order)', () => {
  it.each([
    { name: 'logit-mean with mirror TTA', aggregation: 'logit-mean', tta: 'mirror', ref: REF.logitMeanMirror },
    { name: 'softmax-mean with mirror TTA', aggregation: 'softmax-mean', tta: 'mirror', ref: REF.softmaxMeanMirror },
    { name: 'logit-mean without TTA', aggregation: 'logit-mean', tta: null, ref: REF.logitMeanPlain },
  ] as const)('$name', async ({ aggregation, tta, ref }) => {
    const { data, dims } = crop(await open(CHEST), REF.crop.x, REF.crop.y, REF.crop.z);
    expect(dims).toEqual(REF.dims);
    expect(sha256(data)).toBe(REF.inputSha256); // the same voxels as the Python script read
    const expected = f32(ref);
    const opts = { patch: dims, overlap: 0.5, aggregation, tta } as const;
    const s = await slidingWindowEnsembleScores(preloadedMembers(sessions), data, dims, opts);
    const mask = (await slidingWindowEnsembleInference(preloadedMembers(sessions), data, dims, opts)).mask;
    const n = dims[0] * dims[1] * dims[2];
    let worst = 0;
    let argmaxDiffers = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      for (let c = 0; c < REF.classes; c++) {
        // One patch: the blend divides back to the patch's own averaged output.
        worst = Math.max(worst, Math.abs(s.sums[c * n + i]! / s.weights[i]! - expected[c * n + i]!));
        if (expected[c * n + i]! > expected[best * n + i]!) best = c;
      }
      if (mask[i] !== best) argmaxDiffers++;
    }
    expect(worst).toBeLessThan(MAX_DIFF);
    expect(argmaxDiffers).toBe(0);
  });
});

describe('logit-mean is how nnUNetv2_predict ensembles folds', () => {
  it("the ensemble's blended scores are the mean of each fold's blended scores (real chest CT crop)", async () => {
    const { data, dims } = crop(await open(CHEST), [96, 40], [80, 32], [10, 16]);
    const opts = { patch: [16, 16, 8] as Dims, overlap: 0.5 };
    const ens = await slidingWindowEnsembleScores(preloadedMembers(sessions), data, dims, { ...opts, aggregation: 'logit-mean' });
    const each = await Promise.all(sessions.map((s) => slidingWindowScores(s, data, dims, opts)));
    expect(sha256(ens.weights)).toBe(sha256(each[0]!.weights));
    let worst = 0;
    for (let i = 0; i < ens.sums.length; i++) {
      const mean = (each[0]!.sums[i]! + each[1]!.sums[i]! + each[2]!.sums[i]!) / 3;
      worst = Math.max(worst, Math.abs(ens.sums[i]! - mean));
    }
    expect(worst).toBeLessThan(MAX_DIFF);
  });
});
