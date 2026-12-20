/**
 * Voxel orientation for model inference (pure, unit-tested).
 *
 * A model manifest declares the voxel order its network was trained on:
 *   - `native` (default): the image as stored. For a local NIfTI / NRRD that
 *     is the file's own voxel order (the shell keeps the parsed source volume
 *     for this); for DICOM / IDC series it is OHIF's display order (LPS
 *     patient axes, slices sorted along the normal).
 *   - a three-letter axis code such as `RAS` or `LPS`: the input is reoriented
 *     to the closest voxel order whose i, j, k axes point to those anatomical
 *     directions (nibabel's `as_closest_canonical` for RAS). This is a pure
 *     permutation / flip of the voxel lattice: no interpolation, and oblique
 *     acquisitions keep their tilt in the affine.
 *
 * The output label volume comes back on the model's grid together with its
 * voxel→RAS affine and is mapped onto OHIF's display geometry with
 * {@link resampleLabelsToGeometry}; because every grid involved is a
 * permutation / flip of the same lattice, that mapping is exact.
 */

import type { Affine, Vec3 } from '../ohif/geometry';
import { maxOf } from '../stats/extent';

export type AxisCode = string;
export type ModelOrientation = 'native' | AxisCode;

const PAIRS: Record<string, { axis: 0 | 1 | 2; sign: 1 | -1 }> = {
  R: { axis: 0, sign: 1 },
  L: { axis: 0, sign: -1 },
  A: { axis: 1, sign: 1 },
  P: { axis: 1, sign: -1 },
  S: { axis: 2, sign: 1 },
  I: { axis: 2, sign: -1 },
};
const LETTERS = [
  ['L', 'R'],
  ['P', 'A'],
  ['I', 'S'],
] as const;

/** True for `native` or a valid three-letter code (one of R/L, A/P, S/I each). */
export function isModelOrientation(v: unknown): v is ModelOrientation {
  if (v === 'native') return true;
  if (typeof v !== 'string' || v.length !== 3) return false;
  const axes = [...v].map((c) => PAIRS[c]?.axis);
  return axes.every((a) => a !== undefined) && new Set(axes).size === 3;
}

/** Anatomical direction each voxel axis points to (RAS world), e.g. "LPS". */
export function axisCodes(affineRas: Affine): AxisCode {
  const used = new Set<number>();
  // Assign the strongest component first so a near-45° axis does not steal
  // the world axis of a cleaner one.
  const order = [0, 1, 2]
    .map((c) => ({ c, m: maxOf([0, 1, 2].map((r) => Math.abs(affineRas[r]![c]!))) }))
    .sort((a, b) => b.m - a.m)
    .map((x) => x.c);
  const letters: string[] = [];
  for (const c of order) {
    let best = -1;
    let bestAbs = -1;
    for (let r = 0; r < 3; r++) {
      if (used.has(r)) continue;
      const a = Math.abs(affineRas[r]![c]!);
      if (a > bestAbs) {
        bestAbs = a;
        best = r;
      }
    }
    used.add(best);
    letters[c] = LETTERS[best]![affineRas[best]![c]! >= 0 ? 1 : 0];
  }
  return letters.join('');
}

export interface OrientedVolume<T extends ArrayLike<number> = ArrayLike<number>> {
  voxels: T;
  dims: Vec3;
  /** Voxel (i, j, k) → RAS millimetres. */
  affineRas: Affine;
}

/** Voxel spacing (column norms of the affine). */
export function affineSpacing(a: Affine): Vec3 {
  return [0, 1, 2].map((c) => Math.hypot(a[0]![c]!, a[1]![c]!, a[2]![c]!)) as Vec3;
}

/**
 * Axis transform from a source voxel order to `code`: output axis `o` reads
 * source axis `perm[o]`, flipped when `flip[o]`.
 */
export function axisTransform(affineRas: Affine, code: AxisCode): { perm: [number, number, number]; flip: [boolean, boolean, boolean] } {
  if (!isModelOrientation(code) || code === 'native') throw new Error(`Unknown orientation "${code}"`);
  const src = axisCodes(affineRas);
  const perm: [number, number, number] = [0, 0, 0];
  const flip: [boolean, boolean, boolean] = [false, false, false];
  for (let o = 0; o < 3; o++) {
    const want = PAIRS[code[o]!]!;
    const s = [...src].findIndex((c) => PAIRS[c]!.axis === want.axis);
    perm[o] = s;
    flip[o] = PAIRS[src[s]!]!.sign !== want.sign;
  }
  return { perm, flip };
}

/** Reorder a volume's voxels to the closest voxel order matching `code`. */
export function reorientVolume<T extends ArrayLike<number> & { length: number }>(
  vol: OrientedVolume<T>,
  code: AxisCode,
  alloc: (n: number) => { [i: number]: number; length: number } = (n) => new Float32Array(n)
): OrientedVolume<{ [i: number]: number; length: number }> {
  const { perm, flip } = axisTransform(vol.affineRas, code);
  const sd = vol.dims;
  const dims: Vec3 = [sd[perm[0]]!, sd[perm[1]]!, sd[perm[2]]!];
  // Source stride per output axis (negative when flipped) and start offset.
  const sStride = [1, sd[0], sd[0] * sd[1]];
  const step = [0, 1, 2].map((o) => (flip[o] ? -1 : 1) * sStride[perm[o]!]!);
  let start = 0;
  for (let o = 0; o < 3; o++) if (flip[o]) start += (dims[o] - 1) * sStride[perm[o]!]!;
  const out = alloc(dims[0] * dims[1] * dims[2]);
  let n = 0;
  for (let k = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      let s = start + k * step[2]! + j * step[1]!;
      for (let i = 0; i < dims[0]; i++, s += step[0]!) out[n++] = vol.voxels[s]!;
    }
  }
  // New affine: column o = ±source column perm[o]; origin moves to the first
  // voxel of the flipped axes.
  const a = vol.affineRas;
  const affineRas: Affine = [0, 1, 2].map((r) => {
    const row = [0, 1, 2].map((o) => (flip[o] ? -1 : 1) * a[r]![perm[o]!]!);
    let t = a[r]![3]!;
    for (let o = 0; o < 3; o++) if (flip[o]) t += (dims[o] - 1) * a[r]![perm[o]!]!;
    return [...row, t];
  });
  affineRas.push([0, 0, 0, 1]);
  return { voxels: out, dims, affineRas };
}

/** Voxel→RAS affine of an LPS geometry (OHIF / DICOM). */
export function lpsAffineToRas(lps: Affine): Affine {
  return lps.map((row, r) => (r < 2 ? row.map((v) => (v === 0 ? 0 : -v)) : row.slice()));
}

export interface ModelInput {
  voxels: Int16Array | Uint16Array | Int32Array | Uint8Array | Float32Array;
  dims: Vec3;
  spacing: Vec3;
  /** RAS position of voxel (0, 0, 0). */
  origin: Vec3;
  /** Voxel→RAS affine of the model grid (to map the output back). */
  affineRas: Affine;
  /** Axis code of the model grid, e.g. "LPI" for an OHIF axial CT. */
  axes: AxisCode;
}

/**
 * The volume handed to the network: `source` as is for `native`, otherwise
 * reoriented to the declared axis code.
 */
export function modelInput(
  source: OrientedVolume<Int16Array | Uint16Array | Int32Array | Uint8Array | Float32Array>,
  orientation: ModelOrientation
): ModelInput {
  const grid =
    orientation === 'native'
      ? source
      : (reorientVolume(source, orientation, (n) => new Float32Array(n)) as OrientedVolume<Float32Array>);
  const a = grid.affineRas;
  return {
    voxels: grid.voxels,
    dims: grid.dims,
    spacing: affineSpacing(a),
    origin: [a[0]![3]!, a[1]![3]!, a[2]![3]!],
    affineRas: a,
    axes: axisCodes(a),
  };
}
