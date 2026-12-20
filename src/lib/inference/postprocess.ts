/**
 * Resample a label mask back to the original volume grid using nearest-neighbour
 * interpolation. Trilinear is wrong for categorical labels; nearest preserves
 * label identity. Used to push the model-grid mask onto the source CT/MR grid.
 */
import type { Bytes } from '../../types';

export function resampleNearest(
  src: Uint8Array,
  srcDims: readonly [number, number, number],
  dstDims: readonly [number, number, number]
): Bytes {
  const [sx, sy, sz] = srcDims;
  const [dx, dy, dz] = dstDims;
  const out = new Uint8Array(new ArrayBuffer(dx * dy * dz)) as Bytes;

  const rx = sx / dx;
  const ry = sy / dy;
  const rz = sz / dz;

  for (let k = 0; k < dz; k++) {
    const sZ = Math.min(sz - 1, Math.floor((k + 0.5) * rz));
    for (let j = 0; j < dy; j++) {
      const sY = Math.min(sy - 1, Math.floor((j + 0.5) * ry));
      for (let i = 0; i < dx; i++) {
        const sX = Math.min(sx - 1, Math.floor((i + 0.5) * rx));
        out[k * dx * dy + j * dx + i] = src[sZ * sx * sy + sY * sx + sX]!;
      }
    }
  }
  return out;
}

/**
 * Per-label voxel counts. Useful for the "volumetrics" panel.
 */
export function labelCounts(mask: Uint8Array): Record<number, number> {
  const out: Record<number, number> = {};
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

/** Labels a one-byte mask holds: 0 to 255. */
export const MAX_CLASSES = 256;

/** The sentence for a model with more classes than a mask holds (sliding window and whole volume). */
export function tooManyClassesMessage(C: number, max = MAX_CLASSES): string {
  return `The model returns ${C} classes; a mask holds at most ${max} (labels 0 to ${max - 1}).`;
}

/**
 * The label of each voxel from a whole-volume model's output `[C, Z, Y, X]`
 * (x fastest): the class with the largest value. Refuses a model with more
 * classes than a one-byte mask holds, before any label is written (#179), with
 * the sliding window's sentence. Counts the voxels where a class value is not a
 * number, as the sliding window's `nonFiniteVoxels` (#172).
 */
export function wholeVolumeArgmax(
  data: ArrayLike<number>,
  C: number,
  dims: [number, number, number]
): { mask: Bytes; numClasses: number; nonFiniteVoxels: number } {
  if (C > MAX_CLASSES) throw new Error(tooManyClassesMessage(C));
  const [X, Y, Z] = dims;
  const n = X * Y * Z;
  const mask = new Uint8Array(new ArrayBuffer(n)) as Bytes;
  let nonFiniteVoxels = 0;
  for (let idx = 0; idx < n; idx++) {
    let best = 0;
    let bestVal = -Infinity;
    let finite = true;
    for (let c = 0; c < C; c++) {
      const v = data[c * n + idx]!;
      if (v - v !== 0) finite = false;
      if (v > bestVal) {
        bestVal = v;
        best = c;
      }
    }
    if (!finite) nonFiniteVoxels++;
    mask[idx] = best;
  }
  return { mask, numClasses: C, nonFiniteVoxels };
}
