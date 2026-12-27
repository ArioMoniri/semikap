/**
 * A radiology instance segmenter (SOLO, Decoupled SOLO, SOLOv2) run on the
 * images of the series as the viewer shows it, as the box detectors run
 * (src/lib/boxes/slice-run.ts): each image normalised to grey, copied to
 * R, G, B, resized to the model input (fit: the shape kept, padded right and
 * below), run and decoded (src/lib/instances/solo.ts) into mask findings on
 * that image, best first. Runtime-agnostic.
 */
import type { ModelManifest } from '../../types';
import { imageToInput, inputTransform } from '../boxes/preprocess';
import { sliceGrey } from '../boxes/slice-run';
import { sliceInstanceFindings, type ProductRef, type SliceMaskFinding } from '../boxes/coords';
import { decodeSolo, type SoloTensor } from './solo';

export interface InstanceRunArgs {
  voxels: ArrayLike<number>;
  dims: [number, number, number];
  manifest: ModelManifest;
  model: ProductRef;
  sopInstanceUids?: readonly string[];
  slices?: readonly number[];
  run(input: Float32Array, dims: [1, 3, number, number]): Promise<Record<string, SoloTensor>>;
  onProgress?(done: number, total: number): void;
}

export async function runSliceInstances(a: InstanceRunArgs): Promise<SliceMaskFinding[]> {
  const out = a.manifest.output;
  const inf = a.manifest.inference;
  if (out.type !== 'instance-segmentation' || inf.type !== 'slice') throw new Error('This model is not an instance segmenter.');
  const [w, h, d] = a.dims;
  const slices = a.slices ?? Array.from({ length: d }, (_, k) => k);
  const t = inputTransform({ width: w, height: h }, { width: inf.inputSize[0], height: inf.inputSize[1] }, inf.resize);
  const found: SliceMaskFinding[] = [];
  for (let n = 0; n < slices.length; n++) {
    const k = slices[n]!;
    if (!(k >= 0 && k < d)) throw new Error(`There is no image ${k + 1} in this series of ${d}.`);
    const input = imageToInput({ grey: sliceGrey(a.voxels, a.dims, k, a.manifest.normalization), width: w, height: h }, t, inf.mean, inf.std);
    const res = await a.run(input, [1, 3, t.inputHeight, t.inputWidth]);
    const inst = decodeSolo(res, out, t);
    found.push(...sliceInstanceFindings(inst, { slice: k, sopInstanceUid: a.sopInstanceUids?.[k] ?? `image-${k}` }, out.labels, a.model));
    a.onProgress?.(n + 1, slices.length);
  }
  return found.sort((p, q) => q.score - p.score);
}
