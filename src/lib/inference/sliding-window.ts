import type { ort as Ort } from './ort-runtime';
import type { Bytes } from '../../types';

type InferenceSession = Ort.InferenceSession;
type Tensor = Ort.Tensor;

/**
 * Sliding-window 3D inference. Mirrors the algorithm used by MONAI's
 * SlidingWindowInferer:
 *   - Walk the volume in overlapping patches at the model's expected size.
 *   - For each patch: run the model, weight the output with a Gaussian kernel
 *     centred on the patch (so contributions taper at tile boundaries), and
 *     accumulate into a per-class sum buffer plus a per-voxel weight buffer.
 *   - At the end: per-voxel argmax over (sum / weight). Equivalent to the
 *     argmax over sum alone, so we skip the division.
 *
 * The Gaussian weighting eliminates the ridge artefacts you get with uniform
 * (constant=1) blending where two tiles meet — a clinically meaningful win at
 * organ boundaries, with effectively zero compute cost vs. the inference time.
 *
 * A volume smaller than the patch along an axis (a thin slab, a study with few
 * slices) is padded for the model and the padding is cropped on the way back
 * (issue #148). On each such axis, separately:
 *   - the volume sits in the middle of the patch, as MONAI places it:
 *     floor((patch - extent) / 2) positions before it, the rest after;
 *   - a padded position holds a copy of the nearest voxel of the volume on
 *     that axis (the first or last row, column or slice), so padding never
 *     adds a value the image does not have. A constant would be a different
 *     tissue under each normalisation (0 is air after a CT window, the mean
 *     after z-score) and puts a step at the edge of the volume; a model that
 *     looks at a neighbourhood and marks low values, or one that marks high
 *     values, can then mark voxels next to that step;
 *   - only the patch positions that hold volume voxels are written back, for
 *     every class and for the blending weights, each to its own (x, y, z).
 * Nothing is padded on an axis where the volume is at least as large as the
 * patch: those results are the same, bit for bit, as before padding existed.
 */

export type BlendMode = 'gaussian' | 'constant';

export interface SlidingWindowOptions {
  patch: [number, number, number];
  overlap: number;
  blend?: BlendMode;
  /** Class count the model must return; otherwise taken from the first patch. */
  numClasses?: number;
  inputName?: string;
  onProgress?: (fraction: number) => void;
}

export interface SlidingWindowResult {
  mask: Bytes;
  dims: [number, number, number];
  numClasses: number;
}

/** Blended model output before the argmax, on the volume grid (x fastest). */
export interface SlidingWindowScores {
  /** Weighted sum of the model output, class after class: `sums[c * X * Y * Z + z * X * Y + y * X + x]`. */
  sums: Float32Array;
  /** Sum of the blending weights each voxel received: `weights[z * X * Y + y * X + x]`. */
  weights: Float32Array;
  dims: [number, number, number];
  numClasses: number;
}

/** Where the tiles of one axis start, and which patch positions hold volume voxels. */
interface AxisPlan {
  /** Volume index of the first voxel each tile covers. */
  starts: number[];
  /** Padded patch positions before the volume: 0 unless the volume is smaller than the patch. */
  before: number;
  /** Patch positions that hold volume voxels: min(patch, extent). */
  span: number;
}

function planAxis(extent: number, patch: number, step: number): AxisPlan {
  if (extent <= patch) return { starts: [0], before: Math.floor((patch - extent) / 2), span: extent };
  const starts: number[] = [];
  for (let s = 0; s + patch <= extent; s += step) starts.push(s);
  if (starts[starts.length - 1]! + patch < extent) starts.push(extent - patch);
  return { starts, before: 0, span: patch };
}

/**
 * Volume index a patch position reads on a padded axis: its own voxel, or the
 * nearest one of the volume when the position is padding.
 */
function clampIndex(i: number, extent: number): number {
  return i < 0 ? 0 : i >= extent ? extent - 1 : i;
}

/**
 * Run the model over the volume patch by patch and blend its output: the
 * weighted class sums and the weights, before the argmax.
 */
export async function slidingWindowScores(
  session: InferenceSession,
  volume: Float32Array,
  dims: [number, number, number],
  opts: SlidingWindowOptions
): Promise<SlidingWindowScores> {
  const [X, Y, Z] = dims;
  const [PX, PY, PZ] = opts.patch;
  for (const n of [X, Y, Z, PX, PY, PZ]) {
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`Volume size [${dims.join(',')}] and patch [${opts.patch.join(',')}] must be whole numbers of at least 1.`);
    }
  }
  if (volume.length !== X * Y * Z) {
    throw new Error(`The volume has ${volume.length} voxels, not the ${X * Y * Z} of a ${X} × ${Y} × ${Z} grid.`);
  }
  const overlap = Math.max(0, Math.min(0.95, opts.overlap));
  const stride: [number, number, number] = [
    Math.max(1, Math.floor(PX * (1 - overlap))),
    Math.max(1, Math.floor(PY * (1 - overlap))),
    Math.max(1, Math.floor(PZ * (1 - overlap))),
  ];
  const blend: BlendMode = opts.blend ?? 'gaussian';

  const inputName = opts.inputName ?? session.inputNames[0]!;

  const ax = planAxis(X, PX, stride[0]);
  const ay = planAxis(Y, PY, stride[1]);
  const az = planAxis(Z, PZ, stride[2]);
  const padX = X < PX;

  const totalTiles = ax.starts.length * ay.starts.length * az.starts.length;
  let tileIdx = 0;

  // Infer number of classes from the first patch.
  let numClasses = opts.numClasses ?? 0;
  let sums: Float32Array | null = null;
  const weights = new Float32Array(X * Y * Z);

  // Reusable patch buffer. Every position is written for every tile.
  const patchBuf = new Float32Array(PX * PY * PZ);

  // Pre-compute the per-patch weighting kernel.
  const kernel = blend === 'gaussian' ? gaussian3D(PX, PY, PZ) : constant3D(PX, PY, PZ);

  // The runtime the session was created with (src/lib/inference/ort-runtime.ts).
  const { ort } = await import('./ort-runtime');

  const slabXY = X * Y;
  const patchSlabXY = PX * PY;

  for (const z0 of az.starts) {
    for (const y0 of ay.starts) {
      for (const x0 of ax.starts) {
        // Copy the patch from the volume. A position past the volume on a
        // padded axis reads the nearest voxel of the volume on that axis.
        for (let pz = 0; pz < PZ; pz++) {
          const sz = clampIndex(z0 + pz - az.before, Z);
          for (let py = 0; py < PY; py++) {
            const sy = clampIndex(y0 + py - ay.before, Y);
            const srcRow = sz * slabXY + sy * X;
            const dstRow = pz * patchSlabXY + py * PX;
            if (padX) {
              for (let px = 0; px < PX; px++) {
                patchBuf[dstRow + px] = volume[srcRow + clampIndex(px - ax.before, X)]!;
              }
            } else {
              patchBuf.set(volume.subarray(srcRow + x0, srcRow + x0 + PX), dstRow);
            }
          }
        }

        const input: Tensor = new ort.Tensor('float32', patchBuf, [1, 1, PZ, PY, PX]);
        const output = await session.run({ [inputName]: input });
        const outName = session.outputNames[0]!;
        const outTensor = output[outName]!;
        const data = outTensor.data as Float32Array;
        const dimsOut = outTensor.dims;

        // Expect [N=1, C, Z, Y, X].
        if (dimsOut.length !== 5 || dimsOut[0] !== 1) {
          throw new Error(
            `Unexpected model output dims [${dimsOut.join(',')}] — expected [1, C, Z, Y, X].`
          );
        }
        // The write-back below indexes the output as a patch-sized grid.
        if (dimsOut[2] !== PZ || dimsOut[3] !== PY || dimsOut[4] !== PX) {
          throw new Error(
            `Model output dims [${dimsOut.join(',')}] do not match the patch — expected [1, C, ${PZ}, ${PY}, ${PX}].`
          );
        }
        const C = dimsOut[1]!;
        if (numClasses === 0) {
          numClasses = C;
        } else if (C !== numClasses) {
          throw new Error(
            `Inconsistent class count across patches: was ${numClasses}, now ${C}.`
          );
        }
        sums ??= new Float32Array(C * X * Y * Z);

        // Accumulate weighted logits: only the patch positions that hold
        // volume voxels, each to its own voxel.
        const sl = sums;
        const pzEnd = az.before + az.span;
        const pyEnd = ay.before + ay.span;
        const pxEnd = ax.before + ax.span;
        // Offset from a patch x position to its volume x.
        const xShift = x0 - ax.before;
        for (let c = 0; c < C; c++) {
          const cOffOut = c * (PX * PY * PZ);
          const cOffSum = c * (X * Y * Z);
          for (let pz = az.before; pz < pzEnd; pz++) {
            const sz = z0 + pz - az.before;
            for (let py = ay.before; py < pyEnd; py++) {
              const sy = y0 + py - ay.before;
              const srcRow = cOffOut + pz * patchSlabXY + py * PX;
              const dstRow = cOffSum + sz * slabXY + sy * X + xShift;
              const kRow = pz * patchSlabXY + py * PX;
              for (let px = ax.before; px < pxEnd; px++) {
                sl[dstRow + px] = sl[dstRow + px]! + data[srcRow + px]! * kernel[kRow + px]!;
              }
            }
          }
        }
        // Spatial weights only depend on (px, py, pz).
        for (let pz = az.before; pz < pzEnd; pz++) {
          const sz = z0 + pz - az.before;
          for (let py = ay.before; py < pyEnd; py++) {
            const sy = y0 + py - ay.before;
            const dstRow = sz * slabXY + sy * X + xShift;
            const kRow = pz * patchSlabXY + py * PX;
            for (let px = ax.before; px < pxEnd; px++) {
              weights[dstRow + px] = weights[dstRow + px]! + kernel[kRow + px]!;
            }
          }
        }

        tileIdx++;
        opts.onProgress?.(tileIdx / totalTiles);
      }
    }
  }

  if (!sums) throw new Error('Inference produced no output.');
  return { sums, weights, dims, numClasses };
}

export async function slidingWindowInference(
  session: InferenceSession,
  volume: Float32Array,
  dims: [number, number, number],
  opts: SlidingWindowOptions
): Promise<SlidingWindowResult> {
  const { sums, weights, numClasses } = await slidingWindowScores(session, volume, dims, opts);
  const [X, Y, Z] = dims;

  // Argmax per voxel. Argmax over (sum/weight) == argmax over sum because the
  // divisor is the same for every class. Voxels with zero weight stay 0.
  const mask = new Uint8Array(new ArrayBuffer(X * Y * Z)) as Bytes;
  const slab = X * Y;
  for (let z = 0; z < Z; z++) {
    for (let y = 0; y < Y; y++) {
      for (let x = 0; x < X; x++) {
        const idx = z * slab + y * X + x;
        if (weights[idx] === 0) continue;
        let best = 0;
        let bestVal = -Infinity;
        for (let c = 0; c < numClasses; c++) {
          const v = sums[c * X * Y * Z + idx]!;
          if (v > bestVal) {
            bestVal = v;
            best = c;
          }
        }
        mask[idx] = best;
      }
    }
  }

  return { mask, dims, numClasses };
}

/**
 * 3D Gaussian importance kernel, centred at the patch centre, with σ = 1/8 of
 * the patch extent on each axis (matches MONAI's default). Normalized so the
 * peak voxel weight equals 1.
 */
function gaussian3D(px: number, py: number, pz: number): Float32Array {
  const out = new Float32Array(px * py * pz);
  const sx = px / 8;
  const sy = py / 8;
  const sz = pz / 8;
  const cx = (px - 1) / 2;
  const cy = (py - 1) / 2;
  const cz = (pz - 1) / 2;
  const inv2sx2 = 1 / (2 * sx * sx);
  const inv2sy2 = 1 / (2 * sy * sy);
  const inv2sz2 = 1 / (2 * sz * sz);
  let max = 0;
  for (let z = 0; z < pz; z++) {
    const dz = z - cz;
    const wz = Math.exp(-dz * dz * inv2sz2);
    for (let y = 0; y < py; y++) {
      const dy = y - cy;
      const wy = Math.exp(-dy * dy * inv2sy2);
      for (let x = 0; x < px; x++) {
        const dx = x - cx;
        const wx = Math.exp(-dx * dx * inv2sx2);
        const v = wx * wy * wz;
        out[z * px * py + y * px + x] = v;
        if (v > max) max = v;
      }
    }
  }
  if (max > 0) {
    for (let i = 0; i < out.length; i++) out[i] = out[i]! / max;
  }
  return out;
}

function constant3D(px: number, py: number, pz: number): Float32Array {
  const out = new Float32Array(px * py * pz);
  out.fill(1);
  return out;
}
