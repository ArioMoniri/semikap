/**
 * The sliding-window code of src/lib/inference/sliding-window.ts as it was before the
 * rolling z-window (issue #194, release slice S2 of #192; commit b58be0d): class sums and
 * weights for the whole volume, argmax at the end. Kept so tests can show that the rolling
 * window gives the same bytes (mask, class sums, weights) on real images.
 *
 * The body is the old code, unchanged, except that:
 *   - the inference function also returns the class sums and the weights it built;
 *   - the exported function is named slidingWindowBefore194, types are local, and imports
 *     are relative to this folder.
 * Do not fix or tidy it: it is the reference.
 */
import type { ort as Ort } from '../../src/lib/inference/ort-runtime';
import type { Bytes, PaddingSpec } from '../../src/types';

type InferenceSession = Ort.InferenceSession;
type Tensor = Ort.Tensor;

type BlendMode = 'gaussian' | 'constant';

/** The constant 0, as MONAI and nnU-Net pad. */
const DEFAULT_PADDING: PaddingSpec = { mode: 'constant', value: 0 };

interface SlidingWindowOptions {
  patch: [number, number, number];
  overlap: number;
  blend?: BlendMode;
  numClasses?: number;
  inputName?: string;
  padding?: PaddingSpec;
  onProgress?: (fraction: number) => void;
}

/** Labels a one-byte mask holds: 0 to 255. */
const MAX_CLASSES = 256;

interface SlidingWindowScores {
  sums: Float32Array;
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

/** The old blendedScores, unchanged. */
async function blendedScores(
  session: InferenceSession,
  volume: Float32Array,
  dims: [number, number, number],
  opts: SlidingWindowOptions,
  maxClasses: number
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
  const padding = opts.padding ?? DEFAULT_PADDING;
  if (padding.mode === 'constant') {
    if (typeof padding.value !== 'number' || !Number.isFinite(padding.value)) throw new Error('The padding constant must be a finite number.');
  } else if (padding.mode !== 'edge') {
    throw new Error('Padding must be a constant or "edge".');
  }
  // The constant; not used with edge padding.
  const padValue = padding.mode === 'constant' ? padding.value : Number.NaN;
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
  const padded = padX || Y < PY || Z < PZ;

  const totalTiles = ax.starts.length * ay.starts.length * az.starts.length;
  let tileIdx = 0;

  // The number of classes comes from the first patch.
  let numClasses = 0;
  let sums: Float32Array | null = null;
  const weights = new Float32Array(X * Y * Z);

  // Reusable patch buffer. Every position is written for every tile.
  const patchBuf = new Float32Array(PX * PY * PZ);

  // Pre-compute the per-patch weighting kernel.
  const kernel = blend === 'gaussian' ? gaussian3D(PX, PY, PZ) : constant3D(PX, PY, PZ);

  // The runtime the session was created with (src/lib/inference/ort-runtime.ts).
  const { ort } = await import('../../src/lib/inference/ort-runtime');

  const slabXY = X * Y;
  const patchSlabXY = PX * PY;

  for (const z0 of az.starts) {
    for (const y0 of ay.starts) {
      for (const x0 of ax.starts) {
        // Copy the patch from the volume. A position past the volume on a
        // padded axis holds the constant, or with edge padding reads the
        // nearest voxel of the volume on that axis.
        if (padding.mode === 'edge') {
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
        } else {
          // Every padded position gets the constant; the volume rows are copied over it.
          if (padded) patchBuf.fill(padValue);
          for (let pz = az.before; pz < az.before + az.span; pz++) {
            const sz = z0 + pz - az.before;
            for (let py = ay.before; py < ay.before + ay.span; py++) {
              const sy = y0 + py - ay.before;
              const src = sz * slabXY + sy * X + x0;
              patchBuf.set(volume.subarray(src, src + ax.span), pz * patchSlabXY + py * PX + ax.before);
            }
          }
        }

        const input: Tensor = new ort.Tensor('float32', patchBuf, [1, 1, PZ, PY, PX]);
        let output: Ort.InferenceSession.OnnxValueMapType | undefined;
        try {
          output = await session.run({ [inputName]: input });
          const outName = session.outputNames[0]!;
          const outTensor = output[outName]!;
          const data = outTensor.data as Float32Array;
          const dimsOut = outTensor.dims;

          // Expect [N=1, C, Z, Y, X].
          if (dimsOut.length !== 5) {
            throw new Error(`The model output has ${dimsOut.length} axes, not 5 (one image, the classes, then z, y and x).`);
          }
          if (dimsOut[0] !== 1) throw new Error(`The model output holds ${dimsOut[0]} images, not 1.`);
          // The write-back below indexes the output as a patch-sized grid.
          if (dimsOut[2] !== PZ || dimsOut[3] !== PY || dimsOut[4] !== PX) {
            throw new Error(`The model returned ${dimsOut[4]} × ${dimsOut[3]} × ${dimsOut[2]} voxels for a ${PX} × ${PY} × ${PZ} patch.`);
          }
          const C = dimsOut[1]!;
          if (tileIdx === 0) {
            if (opts.numClasses !== undefined && C !== opts.numClasses) {
              throw new Error(`The model returns ${C} classes; ${opts.numClasses} were expected.`);
            }
            if (C > maxClasses) {
              throw new Error(`The model returns ${C} classes; a mask holds at most ${maxClasses} (labels 0 to ${maxClasses - 1}).`);
            }
            numClasses = C;
          } else if (C !== numClasses) {
            throw new Error(`The model returned ${numClasses} classes for one patch and ${C} for another.`);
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
        } finally {
          // Free this patch's tensors now, also when its output is refused above:
          // an output on WebGPU holds a GPU buffer until disposed, and
          // JavaScriptCore (Safari, the desktop web view) collects late. The
          // patch buffer itself is reused for the next patch.
          input.dispose?.();
          if (output) for (const t of Object.values(output)) t.dispose?.();
        }

        tileIdx++;
        opts.onProgress?.(tileIdx / totalTiles);
      }
    }
  }

  if (!sums) throw new Error('Inference produced no output.');
  return { sums, weights, dims, numClasses };
}

export async function slidingWindowBefore194(
  session: InferenceSession,
  volume: Float32Array,
  dims: [number, number, number],
  opts: SlidingWindowOptions
): Promise<{ mask: Bytes; dims: [number, number, number]; numClasses: number; sums: Float32Array; weights: Float32Array }> {
  const { sums, weights, numClasses } = await blendedScores(session, volume, dims, opts, MAX_CLASSES);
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

  return { mask, dims, numClasses, sums, weights };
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
