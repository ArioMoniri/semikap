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

/**
 * Eigen-decomposition of a symmetric 3×3 matrix (cyclic Jacobi): values and
 * unit eigenvectors as the columns of `vectors`.
 */
function symmetricEigen3(m: number[][]): { values: number[]; vectors: number[][] } {
  const a = m.map((r) => r.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 60; sweep++) {
    const off = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!);
    if (off < 1e-300) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const apq = a[p]![q]!;
      if (apq === 0) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!;
        const akq = a[k]![q]!;
        a[k]![p] = c * akp - s * akq;
        a[k]![q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!;
        const aqk = a[q]![k]!;
        a[p]![k] = c * apk - s * aqk;
        a[q]![k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!;
        const vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq;
        v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  return { values: [a[0]![0]!, a[1]![1]!, a[2]![2]!], vectors: v };
}

/**
 * Nearest rotation to the voxel axes (polar factor U·Vᵀ of the affine's 3×3
 * part with unit columns), as nibabel's `io_orientation` takes it. Axes the
 * matrix has no rank for come back as zero columns.
 */
function polarFactor(affineRas: Affine): number[][] {
  const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => affineRas[r]![c]!));
  for (let c = 0; c < 3; c++) {
    const n = Math.hypot(m[0]![c]!, m[1]![c]!, m[2]![c]!) || 1;
    for (let r = 0; r < 3; r++) m[r]![c] = m[r]![c]! / n;
  }
  // MᵀM = V S² Vᵀ, then U = M V S⁻¹ and R = U Vᵀ.
  const mtm = [0, 1, 2].map((i) => [0, 1, 2].map((j) => m[0]![i]! * m[0]![j]! + m[1]![i]! * m[1]![j]! + m[2]![i]! * m[2]![j]!));
  const { values, vectors } = symmetricEigen3(mtm);
  const sv = values.map((x) => Math.sqrt(Math.max(0, x)));
  // Singular values from MᵀM carry an error near sqrt(eps): a looser rank
  // cut than numpy's, which only matters for (nearly) degenerate affines.
  const tol = maxOf(sv) * 1e-7;
  const r: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let e = 0; e < 3; e++) {
    if (!(sv[e]! > tol)) continue;
    const ve = [vectors[0]![e]!, vectors[1]![e]!, vectors[2]![e]!];
    const u = [0, 1, 2].map((row) => (m[row]![0]! * ve[0]! + m[row]![1]! * ve[1]! + m[row]![2]! * ve[2]!) / sv[e]!);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i]![j] = r[i]![j]! + u[i]! * ve[j]!;
  }
  return r;
}

/**
 * Anatomical direction each voxel axis points to (RAS world), e.g. "LPS".
 *
 * The rule is nibabel's `io_orientation` (what `aff2axcodes` and most tools
 * use, issue #176): take the rotation nearest to the voxel axes (so shear
 * and scaling do not count), then, strongest axis first, give each voxel
 * axis the world axis it changes most, never one already taken. Up to about
 * 40 degrees of tilt every rule agrees; beyond that this keeps TAMIAS's
 * choice of stored slice layout the same as other tools'.
 */
export function axisCodes(affineRas: Affine): AxisCode {
  const r = polarFactor(affineRas);
  const strength = [0, 1, 2].map((c) => maxOf([0, 1, 2].map((row) => r[row]![c]! ** 2)));
  // Stable sort, strongest first (numpy argsort kind='stable' on -max(R²)).
  const order = [0, 1, 2].sort((a, b) => strength[b]! - strength[a]! || a - b);
  const letters: (string | undefined)[] = [];
  const used = new Set<number>();
  for (const c of order) {
    const col = [0, 1, 2].map((row) => (used.has(row) ? 0 : r[row]![c]!));
    if (col.every((x) => Math.abs(x) <= 1e-8)) continue;
    let best = 0;
    for (let row = 1; row < 3; row++) if (Math.abs(col[row]!) > Math.abs(col[best]!)) best = row;
    used.add(best);
    letters[c] = LETTERS[best]![col[best]! < 0 ? 0 : 1];
  }
  // A degenerate axis (no direction at all): the world axis left, positive.
  for (let c = 0; c < 3; c++) {
    if (letters[c]) continue;
    const free = [0, 1, 2].find((row) => !used.has(row))!;
    used.add(free);
    letters[c] = LETTERS[free]![1];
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
