/**
 * A radiology box detector run on the slices of a series as the viewer shows
 * it: voxels on the display grid (i along a row, j down a column, k the image
 * index), one 2D input per image. Each slice is normalised to 0..1 grey with
 * the manifest's window or min-max, copied to R, G and B, resized to the
 * model's input and normalised again (src/lib/boxes/preprocess.ts); the
 * outputs are decoded (src/lib/boxes/detr.ts) and become findings on that
 * image (src/lib/boxes/coords.ts). Runtime-agnostic: `run` is ONNX Runtime in
 * the inference worker, the saved outputs of a real model in tests.
 */
import type { ModelManifest } from '../../types';
import { decodeDetr, findDetrOutputs, type DetrTensor } from './detr';
import { activationOf } from './manifest';
import { imageToInput, inputTransform } from './preprocess';
import { sliceFindings, type ProductRef, type SliceBoxFinding } from './coords';

export interface SliceRunArgs {
  voxels: ArrayLike<number>;
  /** [columns, rows, images]. */
  dims: [number, number, number];
  manifest: ModelManifest;
  model: ProductRef;
  /** SOP Instance UID of each image, by index; the image's index stands in for one it lacks. */
  sopInstanceUids?: readonly string[];
  /** Which images to run (default all). */
  slices?: readonly number[];
  run(input: Float32Array, dims: [1, 3, number, number]): Promise<Record<string, DetrTensor>>;
  onProgress?(done: number, total: number): void;
}

/** The 0..1 grey image of slice `k`. */
export function sliceGrey(voxels: ArrayLike<number>, dims: [number, number, number], k: number, norm: ModelManifest['normalization']): Float32Array {
  const [w, h] = dims;
  let lo: number;
  let range: number;
  if (norm.type === 'window') {
    lo = norm.level - norm.width / 2;
    range = Math.max(1e-6, norm.width);
  } else if (norm.type === 'minmax') {
    lo = norm.min;
    range = Math.max(1e-6, norm.max - norm.min);
  } else throw new Error('A box detector needs a window or min-max normalisation.');
  const out = new Float32Array(w * h);
  const base = k * w * h;
  for (let i = 0; i < out.length; i++) {
    const v = (Number(voxels[base + i]) - lo) / range;
    // A voxel with no value (NaN) is shown as the lowest value.
    out[i] = v > 0 ? (v < 1 ? v : 1) : 0;
  }
  return out;
}

export async function runSliceDetector(a: SliceRunArgs): Promise<SliceBoxFinding[]> {
  const { manifest } = a;
  const out = manifest.output;
  const inf = manifest.inference;
  if (out.type !== 'detection' || inf.type !== 'slice') throw new Error('This model is not a box detector.');
  const [w, h, d] = a.dims;
  const slices = a.slices ?? Array.from({ length: d }, (_, k) => k);
  const t = inputTransform({ width: w, height: h }, { width: inf.inputSize[0], height: inf.inputSize[1] }, inf.resize);
  const spec = { activation: activationOf(out.decoder), scoreThreshold: out.scoreThreshold, topK: out.topK };
  const found: SliceBoxFinding[] = [];
  let names: { boxes: string; logits: string } | null = null;
  for (let n = 0; n < slices.length; n++) {
    const k = slices[n]!;
    if (!(k >= 0 && k < d)) throw new Error(`There is no image ${k + 1} in this series of ${d}.`);
    const input = imageToInput({ grey: sliceGrey(a.voxels, a.dims, k, manifest.normalization), width: w, height: h }, t, inf.mean, inf.std);
    const res = await a.run(input, [1, 3, t.inputHeight, t.inputWidth]);
    names ??= findDetrOutputs(res, out.outputs);
    const boxes = decodeDetr(res[names.boxes]!, res[names.logits]!, spec, t);
    found.push(...sliceFindings(boxes, { slice: k, sopInstanceUid: a.sopInstanceUids?.[k] ?? `image-${k}` }, out.labels, a.model));
    a.onProgress?.(n + 1, slices.length);
  }
  return found;
}
