/**
 * Patient-space geometry helpers shared by the NIfTI/NRRD → DICOM converter
 * and the OHIF bridge. Pure math, no DOM.
 *
 * Conventions:
 *   - An Affine is a 4×4 row-major matrix mapping voxel (i, j, k, 1) to world
 *     millimetres. NIfTI/NRRD-RAS affines are converted to DICOM LPS with
 *     {@link affineRasToLps} before anything DICOM-shaped is derived.
 *   - Voxel index i runs fastest (DICOM column index), j is the DICOM row
 *     index, k is the slice index.
 */

export type Vec3 = [number, number, number];
export type Affine = number[][];

export function dot(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

export function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}

function norm(a: readonly number[]): number {
  return Math.hypot(a[0]!, a[1]!, a[2]!);
}

export function normalize(a: readonly number[]): Vec3 {
  const n = norm(a);
  if (n === 0) return [0, 0, 0];
  return [a[0]! / n, a[1]! / n, a[2]! / n];
}

/** Flip a RAS world affine into DICOM LPS (negate the x and y world rows). */
export function affineRasToLps(ras: Affine): Affine {
  return ras.map((row, r) => (r < 2 ? row.map((v) => (v === 0 ? 0 : -v)) : row.slice()));
}

/** Column `c` (0..2) of the affine's 3×3 part. */
function affineColumn(a: Affine, c: number): Vec3 {
  return [a[0]![c]!, a[1]![c]!, a[2]![c]!];
}

export function voxelToWorld(a: Affine, ijk: readonly number[]): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let r = 0; r < 3; r++) {
    const row = a[r]!;
    out[r] = row[0]! * ijk[0]! + row[1]! * ijk[1]! + row[2]! * ijk[2]! + row[3]!;
  }
  return out;
}

/** NIfTI-1 qform (quaternion) → voxel-to-RAS affine. */
export function quaternionAffine(q: {
  b: number;
  c: number;
  d: number;
  qfac: number;
  pixdim: Vec3;
  offset: Vec3;
}): Affine {
  const { b, c, d } = q;
  let a = 1 - (b * b + c * c + d * d);
  a = a < 1e-7 ? 0 : Math.sqrt(a);
  const r = [
    [a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)],
    [2 * (b * c + a * d), a * a + c * c - b * b - d * d, 2 * (c * d - a * b)],
    [2 * (b * d - a * c), 2 * (c * d + a * b), a * a + d * d - c * c - b * b],
  ];
  const [dx, dy, dz0] = q.pixdim;
  const dz = q.qfac < 0 ? -dz0 : dz0;
  const scale = [dx, dy, dz];
  return [
    [r[0]![0]! * scale[0]!, r[0]![1]! * scale[1]!, r[0]![2]! * scale[2]!, q.offset[0]],
    [r[1]![0]! * scale[0]!, r[1]![1]! * scale[1]!, r[1]![2]! * scale[2]!, q.offset[1]],
    [r[2]![0]! * scale[0]!, r[2]![1]! * scale[1]!, r[2]![2]! * scale[2]!, q.offset[2]],
    [0, 0, 0, 1],
  ].map((row) => row.map((v) => (Object.is(v, -0) ? 0 : v)));
}

export interface SliceGeometry {
  /** DICOM ImageOrientationPatient[0..2]: direction of increasing column index (i). */
  rowCosines: Vec3;
  /** DICOM ImageOrientationPatient[3..5]: direction of increasing row index (j). */
  columnCosines: Vec3;
  /** DICOM PixelSpacing: [spacing between rows (|j step|), between columns (|i step|)]. */
  pixelSpacing: [number, number];
  /** |k step| in mm. */
  sliceThickness: number;
  /** ImagePositionPatient of each slice k (centre of voxel (0, 0, k)). */
  positions: Vec3[];
}

/** DICOM per-slice geometry of an LPS affine with `nz` slices. */
export function sliceGeometry(lps: Affine, nz: number): SliceGeometry {
  const ci = affineColumn(lps, 0);
  const cj = affineColumn(lps, 1);
  const ck = affineColumn(lps, 2);
  const positions: Vec3[] = [];
  for (let k = 0; k < nz; k++) positions.push(voxelToWorld(lps, [0, 0, k]));
  return {
    rowCosines: normalize(ci),
    columnCosines: normalize(cj),
    pixelSpacing: [norm(cj), norm(ci)],
    sliceThickness: norm(ck),
    positions,
  };
}

/** Image-plane metadata of one DICOM slice (cornerstone imagePlaneModule shape). */
export interface ImagePlane {
  imagePositionPatient: Vec3;
  rowCosines: Vec3;
  columnCosines: Vec3;
  rowPixelSpacing: number;
  columnPixelSpacing: number;
  rows: number;
  columns: number;
}

/** Volume geometry in LPS, ITK/cornerstone convention. */
export interface VolumeGeometry {
  dims: Vec3;
  /** [column spacing (i), row spacing (j), slice step (k)] in mm. */
  spacing: Vec3;
  /** Patient position of voxel (0, 0, 0). */
  origin: Vec3;
  /** Row-major 3×3: i direction, j direction, k direction (unit vectors). */
  direction: number[];
}

/**
 * Geometry of a stack of slices that is already sorted in display order.
 * The k direction is the measured step between the first and last slice
 * (so a stack sorted head-to-feet gets a negative-z k axis).
 */
export function geometryFromImagePlanes(planes: ImagePlane[]): VolumeGeometry {
  if (planes.length === 0) throw new Error('No image planes');
  const first = planes[0]!;
  const last = planes[planes.length - 1]!;
  const n = planes.length;
  let kDir: Vec3 = normalize(cross(first.rowCosines, first.columnCosines));
  let kSpacing = 1;
  if (n > 1) {
    const step: Vec3 = [
      (last.imagePositionPatient[0] - first.imagePositionPatient[0]) / (n - 1),
      (last.imagePositionPatient[1] - first.imagePositionPatient[1]) / (n - 1),
      (last.imagePositionPatient[2] - first.imagePositionPatient[2]) / (n - 1),
    ];
    const s = norm(step);
    if (s > 1e-6) {
      kDir = normalize(step);
      kSpacing = s;
    }
  }
  return {
    dims: [first.columns, first.rows, n],
    spacing: [first.columnPixelSpacing, first.rowPixelSpacing, kSpacing],
    origin: [...first.imagePositionPatient] as Vec3,
    direction: [...first.rowCosines, ...first.columnCosines, ...kDir],
  };
}

/**
 * A plain-language warning when the slices of a sorted stack are not evenly
 * spaced (missing slices, mixed acquisitions, variable-pitch stacks), or null.
 * The volume geometry assumes one step from the first to the last slice, so
 * models and masks are misplaced between slices of such a series.
 *
 * Slices that all lie at one position (copies of one slice, two or more)
 * have no step at all: {@link geometryFromImagePlanes} then falls back to
 * 1 mm, which nobody measured, so this warns too and volumes are not given.
 */
export function sliceSpacingWarning(positions: readonly (readonly number[])[], toleranceMm = 0.05): string | null {
  if (positions.length < 2) return null;
  let min = Infinity;
  let max = 0;
  for (let k = 1; k < positions.length; k++) {
    const a = positions[k - 1]!;
    const b = positions[k]!;
    const d = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
    if (d < min) min = d;
    if (d > max) max = d;
  }
  // Under a micrometre between any two slices: one position, rounding aside.
  if (max < 1e-3) {
    return (
      `The ${positions.length} slices of this series all lie at one position, so the slice spacing is not known. ` +
      'Models and exports assume even spacing, so results can be misplaced between slices.'
    );
  }
  if (positions.length < 3) return null;
  if (max - min <= Math.max(toleranceMm, 0.01 * max)) return null;
  return (
    `Slice spacing in this series is not uniform (${min.toFixed(2)} to ${max.toFixed(2)} mm; ` +
    'missing or overlapping slices?). Models and exports assume even spacing, so results can be misplaced between slices.'
  );
}

/** Voxel-to-LPS affine of a {@link VolumeGeometry}. */
export function geometryToAffine(g: VolumeGeometry): Affine {
  const d = g.direction;
  const s = g.spacing;
  return [
    [d[0]! * s[0], d[3]! * s[1], d[6]! * s[2], g.origin[0]],
    [d[1]! * s[0], d[4]! * s[1], d[7]! * s[2], g.origin[1]],
    [d[2]! * s[0], d[5]! * s[1], d[8]! * s[2], g.origin[2]],
    [0, 0, 0, 1],
  ];
}
