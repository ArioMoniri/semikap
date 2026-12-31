/**
 * Cross-backend accuracy cases (issue #40): every bundled example model, fed from the repo's
 * real images, with the measure its output is compared by. Shared by
 *   - tests/backend-parity.test.ts (Node): WASM against the desktop app's native runtime, on its
 *     CPU provider and on its GPU provider where this machine has one, and
 *   - e2e/backend-parity.spec.ts (Chromium): WASM against WebGPU in the browser.
 *
 * Images: examples/CT_AVM.nii.gz (a real head and neck CT angiogram, the app's own example) and
 * examples/pathology/colon_he_cptac_coad.jpg (a real H&E colon section, CPTAC-COAD, CC BY 3.0).
 * No drawn images. Tolerances (the owner's): masks Dice ≥ 0.99, embeddings cosine ≥ 0.999,
 * measured against the CPU result of the same model on the same input.
 */
import { readFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { parseManifest } from '../../src/lib/inference/manifest';
import { modelInput } from '../../src/lib/inference/orientation';
import { preparePreprocessing } from '../../src/lib/inference/preprocess';
import { readNifti } from '../../src/lib/ohif/volume-readers';
import type { BackendKind } from '../../src/lib/inference/backend-plan';

const MIN_DICE = 0.99;
const MIN_COSINE = 0.999;

export interface ParityTensor {
  name: string;
  type: 'float32' | 'int64';
  dims: number[];
  data: Float32Array | BigInt64Array;
}

/** How an output is compared: class masks (argmax over axis 1), a mask from logits > 0, or as vectors. */
export type Measure = 'argmax' | 'threshold' | 'cosine';

export interface ParityCase {
  id: string;
  kind: BackendKind;
  model: string;
  image: string;
  inputs: ParityTensor[];
  /** Outputs to compare, and how. */
  measure: Record<string, Measure>;
  /** An input taken from another case's output on the reference backend (a decoder after its encoder). */
  from?: { case: string; output: string; as: string }[];
}

const CT = 'examples/CT_AVM.nii.gz';
const COLON = 'examples/pathology/colon_he_cptac_coad.jpg';

let colon: { w: number; h: number; rgba: Uint8Array } | null = null;
function colonImage() {
  if (!colon) {
    const d = jpeg.decode(readFileSync(COLON), { useTArray: true });
    colon = { w: d.width, h: d.height, rgba: d.data };
  }
  return colon;
}

/** A size × size RGB crop of the colon section at (x0, y0), sampled every `step` pixels, as NCHW floats. */
function colonCrop(x0: number, y0: number, size: number, step: number, norm: (v: number, c: number) => number): Float32Array {
  const img = colonImage();
  const out = new Float32Array(3 * size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = Math.min(img.w - 1, x0 + x * step);
      const sy = Math.min(img.h - 1, y0 + y * step);
      const p = (sy * img.w + sx) * 4;
      for (let c = 0; c < 3; c++) out[c * size * size + y * size + x] = norm(img.rgba[p + c]!, c);
    }
  }
  return out;
}

const half = (v: number) => (v / 255 - 0.5) / 0.5;
const IMAGENET = { mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] };
const imagenet = (v: number, c: number) => (v / 255 - IMAGENET.mean[c]!) / IMAGENET.std[c]!;
const SAM = { mean: [123.675, 116.28, 103.53], std: [58.395, 57.12, 57.375] };
const sam = (v: number, c: number) => (v - SAM.mean[c]!) / SAM.std[c]!;

/** Four tissue crops across the section (the image is 2560 × 1024). */
const SPOTS: [number, number][] = [
  [600, 300],
  [1100, 420],
  [1500, 250],
  [1900, 500],
];

/** A 64³ patch from the middle of the CT, preprocessed as the app does for this manifest. */
async function ctPatch(manifestFile: string, onnxFile: string): Promise<Float32Array> {
  const raw = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(readFileSync(onnxFile)).digest('hex');
  const manifest = parseManifest({ ...raw, sha256 });
  const vol = await readNifti(new Uint8Array(readFileSync(CT)));
  const input = modelInput(vol, manifest.orientation ?? 'native');
  const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
  const [X, Y, Z] = pre.dims;
  const P = 64;
  const ox = Math.max(0, Math.floor(X / 2 - P / 2));
  const oy = Math.max(0, Math.floor(Y / 2 - P / 2));
  const oz = Math.max(0, Math.floor(Z / 2 - P / 2));
  const out = new Float32Array(P * P * P);
  // pre.data is x-fastest; the model takes [1, 1, D, H, W] with W fastest, the same order.
  for (let z = 0; z < P; z++)
    for (let y = 0; y < P; y++)
      for (let x = 0; x < P; x++) {
        const sx = Math.min(X - 1, ox + x);
        const sy = Math.min(Y - 1, oy + y);
        const sz = Math.min(Z - 1, oz + z);
        out[(z * P + y) * P + x] = pre.data[(sz * Y + sy) * X + sx]!;
      }
  return out;
}

export async function parityCases(): Promise<ParityCase[]> {
  const cases: ParityCase[] = [];
  for (const [id, model, manifest] of [
    ['seg-threshold', 'examples/threshold_seg.onnx', 'examples/threshold_seg.json'],
    ['seg-avm-vessels', 'examples/avm_vessel_bandpass.onnx', 'examples/avm_vessel_bandpass.json'],
    ['seg-liver-vessels', 'examples/liver_vessel_band.onnx', 'examples/liver_vessel_band.json'],
    ['seg-vessel-bands', 'examples/label-mapping/vessel_bands.onnx', 'examples/label-mapping/vessel_bands.json'],
  ] as const) {
    cases.push({
      id,
      kind: 'segmentation',
      model,
      image: CT,
      inputs: [{ name: 'voxels', type: 'float32', dims: [1, 1, 64, 64, 64], data: await ctPatch(manifest, model) }],
      measure: { seg: 'argmax' },
    });
  }
  cases.push({
    id: 'pathology-tissue',
    kind: 'pathology',
    model: 'examples/pathology/tissue_mask.onnx',
    image: COLON,
    inputs: [{ name: 'image', type: 'float32', dims: [1, 3, 256, 256], data: colonCrop(1000, 200, 256, 2, imagenet) }],
    measure: { seg: 'argmax' },
  });
  const batch = new Float32Array(4 * 3 * 32 * 32);
  SPOTS.forEach(([x, y], i) => batch.set(colonCrop(x, y, 32, 8, half), i * 3 * 32 * 32));
  for (const name of ['toy_encoder', 'toy_encoder_b', 'toy_encoder_int8']) {
    cases.push({
      id: `foundation-${name}`,
      kind: 'foundation',
      model: `examples/foundation/${name}.onnx`,
      image: COLON,
      inputs: [{ name: 'pixel_values', type: 'float32', dims: [4, 3, 32, 32], data: batch }],
      measure: { embeddings: 'cosine' },
    });
  }
  const frames = new Float32Array(4 * 3 * 16 * 16);
  SPOTS.forEach(([x, y], i) => frames.set(colonCrop(x, y, 16, 16, half), i * 3 * 16 * 16));
  cases.push({
    id: 'foundation-jepa-encoder',
    kind: 'foundation',
    model: 'examples/foundation/toy_jepa_encoder.onnx',
    image: COLON,
    inputs: [{ name: 'pixel_values_videos', type: 'float32', dims: [1, 4, 3, 16, 16], data: frames }],
    measure: { last_hidden_state: 'cosine' },
  });
  cases.push({
    id: 'foundation-jepa-predictor',
    kind: 'foundation',
    model: 'examples/foundation/toy_jepa_predictor.onnx',
    image: COLON,
    // The encoder gives 64 tokens for 4 frames: the first half predicts the second.
    inputs: [
      { name: 'context_idx', type: 'int64', dims: [1, 32], data: BigInt64Array.from({ length: 32 }, (_, i) => BigInt(i)) },
      { name: 'target_idx', type: 'int64', dims: [1, 32], data: BigInt64Array.from({ length: 32 }, (_, i) => BigInt(32 + i)) },
    ],
    from: [{ case: 'foundation-jepa-encoder', output: 'last_hidden_state', as: 'encoder_tokens' }],
    measure: { predicted_tokens: 'cosine' },
  });
  // SAM (the bundled stand-in encoder and decoder): the section resized to 1024 × 1024.
  cases.push({
    id: 'sam-encoder',
    kind: 'sam',
    model: 'examples/sam-stub/encoder.onnx',
    image: COLON,
    inputs: [{ name: 'pixel_values', type: 'float32', dims: [1, 3, 1024, 1024], data: colonCrop(768, 0, 1024, 1, sam) }],
    measure: { 'image_embeddings.0': 'cosine', 'image_embeddings.1': 'cosine', 'image_embeddings.2': 'cosine' },
  });
  cases.push({
    id: 'sam-decoder',
    kind: 'sam',
    model: 'examples/sam-stub/decoder.onnx',
    image: COLON,
    inputs: [
      { name: 'input_points', type: 'float32', dims: [1, 1, 1, 2], data: Float32Array.from([512, 512]) },
      { name: 'input_labels', type: 'int64', dims: [1, 1, 1], data: BigInt64Array.from([1n]) },
      { name: 'input_boxes', type: 'float32', dims: [1, 1, 4], data: Float32Array.from([300, 300, 724, 724]) },
    ],
    from: ['0', '1', '2'].map((i) => ({ case: 'sam-encoder', output: `image_embeddings.${i}`, as: `image_embeddings.${i}` })),
    measure: { pred_masks: 'threshold', iou_scores: 'cosine' },
  });
  return cases;
}

/** Dice of two label maps over the classes either marks (1 when neither marks anything). */
export function dice(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let inter = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x !== 0) sa++;
    if (y !== 0) sb++;
    if (x !== 0 && x === y) inter++;
  }
  return sa + sb === 0 ? 1 : (2 * inter) / (sa + sb);
}

/** Label map from class scores [1, C, ...]: argmax over axis 1. */
export function argmaxMask(data: ArrayLike<number>, dims: readonly number[]): Uint8Array {
  const C = dims[1]!;
  const n = data.length / C;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let c = 1; c < C; c++) if (data[c * n + i]! > data[best * n + i]!) best = c;
    out[i] = best;
  }
  return out;
}

function thresholdMask(data: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i]! > 0 ? 1 : 0;
  return out;
}

/** Smallest cosine similarity over the rows of the last axis (a whole vector when 1-D). */
export function minRowCosine(a: ArrayLike<number>, b: ArrayLike<number>, dims: readonly number[]): number {
  const d = dims.length > 1 ? dims[dims.length - 1]! : a.length;
  let min = 1;
  for (let r = 0; r < a.length / d; r++) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let j = 0; j < d; j++) {
      const x = a[r * d + j]!;
      const y = b[r * d + j]!;
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
    const c = aa === 0 && bb === 0 ? 1 : ab / Math.sqrt(aa * bb || 1);
    if (c < min) min = c;
  }
  return min;
}

/** The measure of one output pair, and whether it meets the tolerance. */
export function measureOutput(
  m: Measure,
  ref: { data: ArrayLike<number>; dims: readonly number[] },
  got: { data: ArrayLike<number>; dims: readonly number[] }
): { metric: 'dice' | 'cosine'; value: number; ok: boolean; maxAbsDiff: number; marked: number | null } {
  let maxAbsDiff = 0;
  for (let i = 0; i < ref.data.length; i++) maxAbsDiff = Math.max(maxAbsDiff, Math.abs(ref.data[i]! - got.data[i]!));
  if (m === 'cosine') {
    const value = minRowCosine(ref.data, got.data, ref.dims);
    return { metric: 'cosine', value, ok: value >= MIN_COSINE, maxAbsDiff, marked: null };
  }
  const a = m === 'argmax' ? argmaxMask(ref.data, ref.dims) : thresholdMask(ref.data);
  const b = m === 'argmax' ? argmaxMask(got.data, got.dims) : thresholdMask(got.data);
  const value = dice(a, b);
  let marked = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== 0) marked++;
  return { metric: 'dice', value, ok: value >= MIN_DICE, maxAbsDiff, marked };
}
