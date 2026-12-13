/**
 * The rolling z-window of the sliding window (issue #194, release slice S2 of #192) on real
 * images with the real ONNX runtime and the shipped example models:
 *   - parity: the mask, the class sums and the weights are the same, bit for bit, as with the
 *     code before the change (tests/fixtures/sliding-window-before-194.ts, the old function
 *     unchanged), on every voxel. Any difference fails, and the message says how many voxels
 *     differ;
 *   - memory: the buffers slidingWindowInference allocates for the blend span one patch depth
 *     of slices (the z-window), not the whole volume.
 *
 * Images (all real, openly licensed, in the repository):
 *   - examples/real/chest_ct.nii.gz: a chest CT (256 × 196 × 41) from IDC, CC BY 4.0 (#147);
 *   - examples/CT_AVM.nii.gz: a head and neck CT angiogram (256 × 242 × 154) from
 *     niivue-demo-images, whole and cut in memory to a 40-slice slab.
 *
 * Grids and why each is here (patch, stride = floor(patch × 0.75) along z):
 *   - chest CT, threshold_demo_chest.json: 256 × 196 × 41, patch z 32, stride 24. 41 is not a
 *     multiple of 24: z starts 0 and 9, the last one moved back to fit;
 *   - chest CT, threshold_demo.json (3.5 × 3.5 × 4.5 mm): 96 × 74 × 46, smaller than the 64³
 *     patch along z, so it is padded (#148), with constant 0 and with edge padding;
 *   - chest CT on its own grid with the 3 × 3 × 3 mean model (tests/fixtures/onnx/box3_mean.onnx):
 *     41 slices in a 64-slice patch, a model whose output depends on the padding;
 *   - chest CT, label-mapping/vessel_bands.json (0.72 × 0.72 × 1 mm): 468 × 358 × 205, 6 classes,
 *     the run of #194. 205 is not a multiple of 48;
 *   - head and neck CT with the three 1 mm example models: 184 × 174 × 154 (154 = 3 × 48 + 10);
 *   - head and neck CT with vessel_bands.json: 256 × 242 × 154, 6 classes;
 *   - head and neck CT, slices 60 to 99, on its own grid: 40 slices in a 64-slice patch.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { modelInput } from '../src/lib/inference/orientation';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { manifestWindowOptions, slidingWindowInference, slidingWindowScores, type PaddingSpec } from '../src/lib/inference/sliding-window';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { slidingWindowBefore194 } from './fixtures/sliding-window-before-194';

const HEAD_NECK = 'examples/CT_AVM.nii.gz';
const CHEST = 'examples/real/chest_ct.nii.gz';
const THRESHOLD = 'examples/threshold_seg.onnx';
const BANDS = 'examples/label-mapping/vessel_bands.onnx';
const BOX3 = 'tests/fixtures/onnx/box3_mean.onnx';

type Dims = [number, number, number];
type RawManifest = Record<string, unknown>;

const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as RawManifest;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const images = new Map<string, Promise<ScalarVolume>>();
function open(f: string): Promise<ScalarVolume> {
  let v = images.get(f);
  if (!v) {
    v = readNifti(new Uint8Array(readFileSync(f)));
    images.set(f, v);
  }
  return v;
}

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

/** Slices [from, from + count) of a volume: the same voxels, the origin moved along z. */
function slab(vol: ScalarVolume, from: number, count: number): ScalarVolume {
  const per = vol.dims[0] * vol.dims[1];
  const affineRas = vol.affineRas.map((row) => [row[0]!, row[1]!, row[2]!, row[3]! + row[2]! * from]);
  return { ...vol, voxels: vol.voxels.slice(from * per, (from + count) * per), dims: [vol.dims[0], vol.dims[1], count], affineRas };
}

/** A manifest that runs a model on the image's own grid: no resampling, the file's voxel order. */
const ownGrid = (raw: RawManifest, vol: ScalarVolume): RawManifest => ({ ...raw, orientation: 'native', spacing: modelInput(vol, 'native').spacing });

/** The manifest of the 3 × 3 × 3 mean model on the chest CT (as in tests/sliding-window-real-images.test.ts). */
const boxManifest = (vol: ScalarVolume): RawManifest => {
  const raw = readJson('examples/threshold_seg.json');
  return { ...raw, name: 'Box-Mean-Test', spacing: modelInput(vol, 'native').spacing, normalization: { type: 'window', level: 150, width: 100 } };
};

/** Positions where two arrays hold different bits (a float compared by its 32 bits, so -0 and NaN count). */
function differing(a: Float32Array | Uint8Array, b: Float32Array | Uint8Array): number {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  const ua = a instanceof Float32Array ? new Uint32Array(a.buffer, a.byteOffset, a.length) : a;
  const ub = b instanceof Float32Array ? new Uint32Array(b.buffer, b.byteOffset, b.length) : b;
  let n = 0;
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) n++;
  return n;
}

interface Prepared {
  s: Ort.InferenceSession;
  data: Float32Array;
  dims: Dims;
  opts: ReturnType<typeof manifestWindowOptions>;
}

async function prepare(vol: ScalarVolume, onnxFile: string, raw: RawManifest, padding?: PaddingSpec): Promise<Prepared> {
  const inference = { ...(raw.inference as RawManifest), ...(padding ? { padding } : {}) };
  const manifest = parseManifest({ ...raw, inference, sha256: sha256(new Uint8Array(readFileSync(onnxFile))) });
  if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
  const input = modelInput(vol, manifest.orientation ?? 'native');
  const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
  // The options the inference worker passes for this manifest.
  return { s: await session(onnxFile), data: pre.data, dims: pre.dims, opts: manifestWindowOptions(manifest.inference) };
}

/** Old and new code on the same input: voxels that differ in the mask, the class sums and the weights. */
async function compare(p: Prepared) {
  const before = await slidingWindowBefore194(p.s, p.data, p.dims, p.opts);
  const now = await slidingWindowInference(p.s, p.data, p.dims, p.opts);
  const mask = { differ: differing(now.mask, before.mask), labelled: now.mask.reduce((n, l) => n + (l ? 1 : 0), 0) };
  const scores = await slidingWindowScores(p.s, p.data, p.dims, p.opts);
  const result = {
    numClasses: [now.numClasses, scores.numClasses, before.numClasses],
    mask: mask.differ,
    sums: differing(scores.sums, before.sums),
    weights: differing(scores.weights, before.weights),
    labelled: mask.labelled,
  };
  return result;
}

const constant0: PaddingSpec = { mode: 'constant', value: 0 };
const edge: PaddingSpec = { mode: 'edge' };

interface Case {
  name: string;
  image: () => Promise<ScalarVolume>;
  model: string;
  manifest: (vol: ScalarVolume) => RawManifest;
  padding?: PaddingSpec;
  grid: Dims;
  classes: number;
}

const chest = () => open(CHEST);
const headNeck = () => open(HEAD_NECK);
const headNeckSlab = async () => slab(await open(HEAD_NECK), 60, 40);

const CASES: Case[] = [
  { name: 'chest CT, threshold_demo_chest (z 41, stride 24)', image: chest, model: THRESHOLD, manifest: () => readJson('examples/offline/threshold_demo_chest.json'), grid: [256, 196, 41], classes: 2 },
  { name: 'chest CT, threshold_demo_chest, edge padding', image: chest, model: THRESHOLD, manifest: () => readJson('examples/offline/threshold_demo_chest.json'), padding: edge, grid: [256, 196, 41], classes: 2 },
  { name: 'chest CT, threshold_demo (46 slices in a 64 patch), constant 0', image: chest, model: THRESHOLD, manifest: () => readJson('examples/offline/threshold_demo.json'), padding: constant0, grid: [96, 74, 46], classes: 2 },
  { name: 'chest CT, threshold_demo (46 slices in a 64 patch), edge', image: chest, model: THRESHOLD, manifest: () => readJson('examples/offline/threshold_demo.json'), padding: edge, grid: [96, 74, 46], classes: 2 },
  { name: 'chest CT own grid, 3³ mean model, constant 0', image: chest, model: BOX3, manifest: boxManifest, padding: constant0, grid: [256, 196, 41], classes: 2 },
  { name: 'chest CT own grid, 3³ mean model, edge', image: chest, model: BOX3, manifest: boxManifest, padding: edge, grid: [256, 196, 41], classes: 2 },
  { name: 'head and neck CT, threshold_seg', image: headNeck, model: THRESHOLD, manifest: () => readJson('examples/threshold_seg.json'), grid: [184, 174, 154], classes: 2 },
  { name: 'head and neck CT, avm_vessel_bandpass', image: headNeck, model: 'examples/avm_vessel_bandpass.onnx', manifest: () => readJson('examples/avm_vessel_bandpass.json'), grid: [184, 174, 154], classes: 2 },
  { name: 'head and neck CT, liver_vessel_band', image: headNeck, model: 'examples/liver_vessel_band.onnx', manifest: () => readJson('examples/liver_vessel_band.json'), grid: [184, 174, 154], classes: 2 },
  { name: 'head and neck CT, vessel_bands (6 classes)', image: headNeck, model: BANDS, manifest: () => readJson('examples/label-mapping/vessel_bands.json'), grid: [256, 242, 154], classes: 6 },
  { name: 'head and neck CT slab (40 slices in a 64 patch), constant 0', image: headNeckSlab, model: THRESHOLD, manifest: (v) => ownGrid(readJson('examples/threshold_seg.json'), v), padding: constant0, grid: [256, 242, 40], classes: 2 },
  { name: 'head and neck CT slab (40 slices in a 64 patch), edge', image: headNeckSlab, model: THRESHOLD, manifest: (v) => ownGrid(readJson('examples/threshold_seg.json'), v), padding: edge, grid: [256, 242, 40], classes: 2 },
];

describe('rolling z-window: the same bytes as the code before #194 on real images', () => {
  it.each(CASES)('$name: mask, class sums and weights identical on every voxel', async (c) => {
    const vol = await c.image();
    const p = await prepare(vol, c.model, c.manifest(vol), c.padding);
    expect(p.dims).toEqual(c.grid);
    const r = await compare(p);
    expect(r.numClasses).toEqual([c.classes, c.classes, c.classes]);
    // Voxels that differ: every one must be 0.
    expect({ mask: r.mask, sums: r.sums, weights: r.weights }).toEqual({ mask: 0, sums: 0, weights: 0 });
    expect(r.labelled).toBeGreaterThan(0);
  }, 600_000);
});

/**
 * Typed-array bytes allocated by code in src/lib/inference/sliding-window.ts while `fn` runs
 * (a buffer allocated by its own size, not a view of an existing one). Nothing in that file
 * frees a buffer before it returns, so this is also the most it holds at once.
 */
async function allocatedBySlidingWindow<T>(fn: () => Promise<T>): Promise<{ result: T; float32: number; bytes: number }> {
  const counts = { float32: 0, bytes: 0 };
  const fromSlidingWindow = () => {
    const frames = (new Error().stack ?? '').split('\n').slice(1);
    // The first frame outside this file is the code that allocated.
    const caller = frames.find((f) => !f.includes('sliding-window.rolling.test'));
    return caller?.includes('src/lib/inference/sliding-window.ts') ?? false;
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const originals = { Float32Array: g.Float32Array, Uint8Array: g.Uint8Array, ArrayBuffer: g.ArrayBuffer };
  const counting = (name: keyof typeof originals, bytesPer: number, float: boolean) =>
    new Proxy(originals[name] as new (...a: unknown[]) => object, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number' && fromSlidingWindow()) {
          counts.bytes += args[0] * bytesPer;
          if (float) counts.float32 += args[0] * bytesPer;
        }
        return Reflect.construct(target, args, newTarget === undefined ? target : newTarget) as object;
      },
    });
  g.Float32Array = counting('Float32Array', 4, true);
  g.Uint8Array = counting('Uint8Array', 1, false);
  g.ArrayBuffer = counting('ArrayBuffer', 1, false);
  try {
    const result = await fn();
    return { result, ...counts };
  } finally {
    Object.assign(g, originals);
  }
}

describe('rolling z-window: memory (#194)', () => {
  it('vessel_bands on the chest CT (468 × 358 × 205, 6 classes): the blend buffers span the z-window, not the volume', async () => {
    const vol = await chest();
    const p = await prepare(vol, BANDS, readJson('examples/label-mapping/vessel_bands.json'));
    const [X, Y, Z] = p.dims;
    expect(p.dims).toEqual([468, 358, 205]);
    const [PX, PY, PZ] = p.opts.patch;
    const { result, float32, bytes } = await allocatedBySlidingWindow(() => slidingWindowInference(p.s, p.data, p.dims, p.opts));
    expect(result.numClasses).toBe(6);
    const C = result.numClasses;
    // Class sums and weights for one patch depth of slices, plus the patch and its kernel.
    const windowFloat32 = ((C + 1) * X * Y * Math.min(Z, PZ) + 2 * PX * PY * PZ) * 4;
    // Before the change: class sums and weights for the whole volume.
    const wholeVolumeFloat32 = (C + 1) * X * Y * Z * 4;
    expect(wholeVolumeFloat32).toBeGreaterThan(900e6);
    expect({ float32MB: Math.round(float32 / 1e6), totalMB: Math.round(bytes / 1e6) }).toEqual({
      float32MB: Math.round(windowFloat32 / 1e6),
      // And the mask, one byte a voxel: the output.
      totalMB: Math.round((windowFloat32 + X * Y * Z) / 1e6),
    });
  }, 600_000);
});
