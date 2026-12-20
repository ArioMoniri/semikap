/**
 * Minimal NIfTI-1 single-file (.nii) writer for label masks.
 *
 * The NIfTI-1 header is a fixed 348-byte structure followed (after a 4-byte
 * extension flag) by the voxel data. The format spec lives at
 * https://nifti.nimh.nih.gov/nifti-1/documentation/nifti1fields. This writer
 * emits a uint8 mask in [X, Y, Z] order. The voxel→RAS affine is written
 * twice, as the sform rows and as the equivalent qform (quaternion, qfac,
 * pixdim, offsets), so readers that use either agree on where voxels are.
 */

import type { Bytes } from '../../types';
import type { Affine } from '../ohif/geometry';
import { descripWithOrientationNote } from '../ohif/orientation-note';

const DT_UINT8 = 2;
const HEADER_SIZE = 348;
const EXT_FLAG_SIZE = 4;
const VOX_OFFSET = HEADER_SIZE + EXT_FLAG_SIZE; // 352

export interface NiftiWriteParams {
  mask: Uint8Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  origin?: [number, number, number];
  /**
   * Optional sform rows from the source volume — `srowX = [a,b,c,tx]` and
   * friends — when present we copy them verbatim into the output sform/qform
   * so the mask renders in exactly the same world coordinates as the source
   * (including RAS axis flips). When absent we synthesize spacing*identity +
   * origin, which only matches when the source was already axis-aligned.
   */
  srowX?: [number, number, number, number];
  srowY?: [number, number, number, number];
  srowZ?: [number, number, number, number];
  /** Header description (descrip, at most 80 ASCII characters); default "TAMIAS label mask". */
  descrip?: string;
  /**
   * The source image has no orientation (sform_code and qform_code both 0,
   * #176): the mask is written the same way, codes 0 and `spacing` as its
   * pixdim, no transform, so every tool (FSL and nibabel, ITK and Slicer
   * alike) reads it the way it reads the image. The description says so.
   */
  orientationUnknown?: boolean;
}

export function writeNifti1Uint8({ mask, dims, spacing, origin, srowX, srowY, srowZ, descrip, orientationUnknown }: NiftiWriteParams): Bytes {
  const [nx, ny, nz] = dims;
  const expectedVoxels = nx * ny * nz;
  if (mask.length !== expectedVoxels) {
    throw new Error(
      `Mask length ${mask.length} does not match dims ${nx}*${ny}*${nz} = ${expectedVoxels}.`
    );
  }

  const total = VOX_OFFSET + mask.length;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // sizeof_hdr
  dv.setInt32(0, HEADER_SIZE, true);
  // dim_info @ 39 left zero
  // dim[8]: dim[0] = number of dimensions = 3; dim[1..3] = nx, ny, nz; rest 1
  dv.setInt16(40, 3, true);
  dv.setInt16(42, nx, true);
  dv.setInt16(44, ny, true);
  dv.setInt16(46, nz, true);
  dv.setInt16(48, 1, true);
  dv.setInt16(50, 1, true);
  dv.setInt16(52, 1, true);
  dv.setInt16(54, 1, true);

  // intent_p1/p2/p3 = 0; intent_code = 0 (none)
  // datatype = uint8 (2); bitpix = 8
  dv.setInt16(70, DT_UINT8, true);
  dv.setInt16(72, 8, true);

  // slice_start = 0
  // pixdim[0] = qfac and pixdim[1..3] are written with the qform below.
  dv.setFloat32(92, 1.0, true);
  dv.setFloat32(96, 1.0, true);
  dv.setFloat32(100, 1.0, true);
  dv.setFloat32(104, 1.0, true);

  // vox_offset
  dv.setFloat32(108, VOX_OFFSET, true);
  // scl_slope = 1, scl_inter = 0
  dv.setFloat32(112, 1.0, true);
  dv.setFloat32(116, 0.0, true);
  // slice_end = 0; slice_code = 0
  // xyzt_units: meters/seconds bits — set spatial = mm (2), temporal = sec (8) → 2 | 8 = 10
  dv.setUint8(123, 2 | 8);

  // cal_max/cal_min/slice_duration/toffset = 0

  // descrip[80] @ 148 — 80 bytes of plain ASCII
  const what = descrip ?? 'TAMIAS label mask';
  writeAscii(u8, 148, orientationUnknown ? descripWithOrientationNote(what) : what, 80);
  // aux_file[24] @ 228
  writeAscii(u8, 228, '', 24);
  // intent_name[16] @ 328
  writeAscii(u8, 328, 'label', 16);
  // magic "n+1\0" @ 344
  writeAscii(u8, 344, 'n+1', 4);

  if (orientationUnknown) {
    // As the source: qform_code = sform_code = 0, only the voxel size
    // (pixdim[0] = qfac = 1); quatern, offsets and srow stay zero.
    dv.setFloat32(76, 1, true);
    dv.setFloat32(80, spacing[0], true);
    dv.setFloat32(84, spacing[1], true);
    dv.setFloat32(88, spacing[2], true);
    u8.set(mask, VOX_OFFSET);
    return u8 as Bytes;
  }

  // qform_code = 1 (scanner_anatomical), sform_code = 1
  dv.setInt16(252, 1, true);
  dv.setInt16(254, 1, true);

  // srow_x/y/z. Prefer the source affine when we have it (carries any axis
  // flips and rotations); fall back to spacing on the diagonal + origin.
  const ox = srowX?.[3] ?? origin?.[0] ?? 0;
  const oy = srowY?.[3] ?? origin?.[1] ?? 0;
  const oz = srowZ?.[3] ?? origin?.[2] ?? 0;
  const sx = srowX ?? ([spacing[0], 0, 0, ox] as const);
  const sy = srowY ?? ([0, spacing[1], 0, oy] as const);
  const sz = srowZ ?? ([0, 0, spacing[2], oz] as const);
  [sx, sy, sz].forEach((row, r) => row.forEach((v, c) => dv.setFloat32(280 + 16 * r + 4 * c, v, true)));

  // The same affine as a qform, so qform-only readers place voxels identically.
  const q = niftiQuaternion([[...sx], [...sy], [...sz], [0, 0, 0, 1]]);
  dv.setFloat32(76, q.qfac, true);
  dv.setFloat32(80, q.pixdim[0], true);
  dv.setFloat32(84, q.pixdim[1], true);
  dv.setFloat32(88, q.pixdim[2], true);
  dv.setFloat32(256, q.b, true);
  dv.setFloat32(260, q.c, true);
  dv.setFloat32(264, q.d, true);
  dv.setFloat32(268, ox, true);
  dv.setFloat32(272, oy, true);
  dv.setFloat32(276, oz, true);

  // Extension flag (4 bytes) — zero == no extensions.
  // Already zero by default.

  // Voxel data
  u8.set(mask, VOX_OFFSET);
  return u8 as Bytes;
}

function writeAscii(target: Uint8Array, offset: number, value: string, maxLen: number): void {
  const enc = new TextEncoder();
  const bytes = enc.encode(value);
  const n = Math.min(bytes.length, maxLen - 1);
  target.set(bytes.subarray(0, n), offset);
  // Remaining bytes are zero.
}

export interface NiftiQuaternion {
  b: number;
  c: number;
  d: number;
  /** pixdim[0]: -1 when the affine is left-handed (third axis negated). */
  qfac: 1 | -1;
  /** Column lengths of the affine (voxel sizes). */
  pixdim: [number, number, number];
}

/**
 * NIfTI-1 qform parameters of a voxel→RAS affine (port of
 * nifti_mat44_to_quatern from nifti1_io.c): the rotation part is made
 * orthogonal by polar decomposition, a left-handed matrix gets qfac = -1 and
 * its third column negated, and the quaternion is returned with a >= 0.
 */
export function niftiQuaternion(affine: Affine): NiftiQuaternion {
  const col = (c: number) => [affine[0]![c]!, affine[1]![c]!, affine[2]![c]!];
  const cols = [col(0), col(1), col(2)];
  const pixdim = cols.map((v) => Math.hypot(v[0]!, v[1]!, v[2]!)) as [number, number, number];
  // Columns → unit vectors (a zero column becomes the matching unit axis).
  const unit = cols.map((v, i) => {
    const n = pixdim[i]!;
    if (n === 0) {
      pixdim[i] = 1;
      return [0, 1, 2].map((k) => (k === i ? 1 : 0));
    }
    return v.map((x) => x / n);
  });
  // R[r][c]: row r, column c (columns are the voxel axes).
  let R = [0, 1, 2].map((r) => [0, 1, 2].map((c) => unit[c]![r]!));
  R = polar(R);
  let qfac: 1 | -1 = 1;
  if (det3(R) < 0) {
    qfac = -1;
    for (let r = 0; r < 3; r++) R[r]![2] = -R[r]![2]!;
  }
  const [r11, r12, r13] = R[0]!;
  const [r21, r22, r23] = R[1]!;
  const [r31, r32, r33] = R[2]!;
  let a = r11! + r22! + r33! + 1;
  let b: number, c: number, d: number;
  if (a > 0.5) {
    a = 0.5 * Math.sqrt(a);
    b = (0.25 * (r32! - r23!)) / a;
    c = (0.25 * (r13! - r31!)) / a;
    d = (0.25 * (r21! - r12!)) / a;
  } else {
    const xd = 1 + r11! - (r22! + r33!);
    const yd = 1 + r22! - (r11! + r33!);
    const zd = 1 + r33! - (r11! + r22!);
    if (xd > 1) {
      b = 0.5 * Math.sqrt(xd);
      c = (0.25 * (r12! + r21!)) / b;
      d = (0.25 * (r13! + r31!)) / b;
      a = (0.25 * (r32! - r23!)) / b;
    } else if (yd > 1) {
      c = 0.5 * Math.sqrt(yd);
      b = (0.25 * (r12! + r21!)) / c;
      d = (0.25 * (r23! + r32!)) / c;
      a = (0.25 * (r13! - r31!)) / c;
    } else {
      d = 0.5 * Math.sqrt(zd);
      b = (0.25 * (r13! + r31!)) / d;
      c = (0.25 * (r23! + r32!)) / d;
      a = (0.25 * (r21! - r12!)) / d;
    }
    if (a < 0) {
      b = -b;
      c = -c;
      d = -d;
    }
  }
  const z = (v: number) => (Object.is(v, -0) || Math.abs(v) < 1e-12 ? 0 : v);
  return { b: z(b), c: z(c), d: z(d), qfac, pixdim };
}

function det3(m: number[][]): number {
  return (
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
  );
}

function inverseTranspose3(m: number[][]): number[][] {
  const det = det3(m);
  const cof = (r: number, c: number) => {
    const rs = [0, 1, 2].filter((i) => i !== r);
    const cs = [0, 1, 2].filter((i) => i !== c);
    const v = m[rs[0]!]![cs[0]!]! * m[rs[1]!]![cs[1]!]! - m[rs[0]!]![cs[1]!]! * m[rs[1]!]![cs[0]!]!;
    return ((r + c) % 2 === 0 ? v : -v) / det;
  };
  // (M^-1)^T = cofactor(M) / det(M)
  return [0, 1, 2].map((r) => [0, 1, 2].map((c) => cof(r, c)));
}

/** gzip (RFC 1952) with the platform CompressionStream: a `.nii` becomes a `.nii.gz`. */
export async function gzipBytes(bytes: Uint8Array): Promise<Bytes> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Closest orthogonal matrix (polar decomposition by Newton iteration). */
function polar(m: number[][]): number[][] {
  let x = m.map((r) => [...r]);
  for (let it = 0; it < 50; it++) {
    const y = inverseTranspose3(x);
    const next = x.map((r, i) => r.map((v, j) => 0.5 * (v + y[i]![j]!)));
    let diff = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) diff = Math.max(diff, Math.abs(next[i]![j]! - x[i]![j]!));
    x = next;
    if (diff < 1e-12) break;
  }
  return x;
}
