/**
 * Minimal NIfTI-1 and NRRD readers that keep the full voxel→world affine.
 *
 * These feed {@link volumeToDicomSeries}: OHIF only understands DICOM, so a
 * NIfTI/NRRD volume is converted in memory to a DICOM series with geometry
 * taken from the affine below. Everything runs locally (DecompressionStream
 * for gzip); nothing is uploaded.
 */

import { quaternionAffine, type Affine, type Vec3 } from './geometry';

export type ScalarVoxels = Int16Array | Uint16Array | Int32Array | Uint8Array | Float32Array;

export interface ScalarVolume {
  /** x-fastest voxel intensities (rescale already applied). */
  voxels: ScalarVoxels;
  dims: Vec3;
  /** Voxel (i, j, k) → RAS millimetres, 4×4 row-major. */
  affineRas: Affine;
  /**
   * The file does not say how it is oriented (NIfTI with sform_code and
   * qform_code both 0): `affineRas` is the old Analyze guess, so left and
   * right may be swapped (issue #176).
   */
  orientationUnknown?: true;
}

async function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return gunzip(bytes);
  return bytes;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readTyped(
  view: DataView,
  offset: number,
  count: number,
  kind: 'u8' | 'i8' | 'i16' | 'u16' | 'i32' | 'u32' | 'f32' | 'f64',
  le: boolean
): ScalarVoxels {
  switch (kind) {
    case 'u8': {
      const out = new Uint8Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getUint8(offset + i);
      return out;
    }
    case 'i8': {
      const out = new Int16Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getInt8(offset + i);
      return out;
    }
    case 'i16': {
      const out = new Int16Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getInt16(offset + 2 * i, le);
      return out;
    }
    case 'u16': {
      const out = new Uint16Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getUint16(offset + 2 * i, le);
      return out;
    }
    case 'i32': {
      const out = new Int32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getInt32(offset + 4 * i, le);
      return out;
    }
    case 'u32': {
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getUint32(offset + 4 * i, le);
      return out;
    }
    case 'f32': {
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getFloat32(offset + 4 * i, le);
      return out;
    }
    case 'f64': {
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getFloat64(offset + 8 * i, le);
      return out;
    }
  }
}

const NIFTI_TYPES: Record<number, { kind: Parameters<typeof readTyped>[3]; size: number }> = {
  2: { kind: 'u8', size: 1 },
  4: { kind: 'i16', size: 2 },
  8: { kind: 'i32', size: 4 },
  16: { kind: 'f32', size: 4 },
  64: { kind: 'f64', size: 8 },
  256: { kind: 'i8', size: 1 },
  512: { kind: 'u16', size: 2 },
  768: { kind: 'u32', size: 4 },
};

/** Decode a single-file NIfTI-1 (.nii / .nii.gz). */
export async function readNifti(input: Uint8Array): Promise<ScalarVolume> {
  const buf = await gunzipIfNeeded(input);
  if (buf.length < 348) throw new Error('NIfTI header too short');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let le = true;
  if (view.getInt32(0, true) !== 348) {
    if (view.getInt32(0, false) === 348) le = false;
    else if (view.getInt32(0, true) === 540) throw new Error('NIfTI-2 files are not supported; save as NIfTI-1.');
    else throw new Error('Not a NIfTI-1 file');
  }
  const ndim = view.getInt16(40, le);
  const dims: Vec3 = [view.getInt16(42, le), Math.max(1, view.getInt16(44, le)), Math.max(1, view.getInt16(46, le))];
  if (ndim < 2 || dims[0] < 1) throw new Error(`Unsupported NIfTI dimensionality (dim[0]=${ndim})`);
  for (let d = 4; d <= Math.min(ndim, 7); d++) {
    if (view.getInt16(40 + 2 * d, le) > 1) {
      throw new Error('4D NIfTI volumes are not supported; extract a single 3D volume first.');
    }
  }
  const datatype = view.getInt16(70, le);
  const t = NIFTI_TYPES[datatype];
  if (!t) throw new Error(`Unsupported NIfTI datatype ${datatype}`);
  const voxOffset = Math.max(352, Math.trunc(view.getFloat32(108, le)));
  const count = dims[0] * dims[1] * dims[2];
  if (voxOffset + count * t.size > buf.length) throw new Error('NIfTI file is truncated');
  let voxels = readTyped(view, voxOffset, count, t.kind, le);

  const slope = view.getFloat32(112, le);
  const inter = view.getFloat32(116, le);
  if (Number.isFinite(slope) && Number.isFinite(inter) && slope !== 0 && (slope !== 1 || inter !== 0)) {
    const scaled = new Float32Array(count);
    for (let i = 0; i < count; i++) scaled[i] = voxels[i]! * slope + inter;
    voxels = scaled;
  }

  const pixdim: Vec3 = [
    Math.abs(view.getFloat32(80, le)) || 1,
    Math.abs(view.getFloat32(84, le)) || 1,
    Math.abs(view.getFloat32(88, le)) || 1,
  ];
  const qformCode = view.getInt16(252, le);
  const sformCode = view.getInt16(254, le);
  // Which transform to use is nibabel's rule (get_best_affine): sform, then
  // qform, whenever its code is not 0.
  if (sformCode !== 0) {
    const affineRas: Affine = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => view.getFloat32(280 + 16 * r + 4 * c, le)));
    affineRas.push([0, 0, 0, 1]);
    return { voxels, dims, affineRas };
  }
  if (qformCode !== 0) {
    const affineRas = quaternionAffine({
      b: view.getFloat32(256, le),
      c: view.getFloat32(260, le),
      d: view.getFloat32(264, le),
      qfac: view.getFloat32(76, le) < 0 ? -1 : 1,
      pixdim,
      offset: [view.getFloat32(268, le), view.getFloat32(272, le), view.getFloat32(276, le)],
    });
    return { voxels, dims, affineRas };
  }
  // No orientation in the header: the Analyze rule nibabel (and most tools)
  // follow, so the file opens the same way round as there: x stored right
  // to left (LAS), origin at the centre of the grid. The caller shows that
  // the file does not say which side is which (issue #176).
  const zoom = (d: number) => {
    const v = view.getFloat32(76 + 4 * d, le);
    return Number.isFinite(v) && v !== 0 ? v : 1;
  };
  const z: Vec3 = [-zoom(1), ndim >= 2 ? zoom(2) : 1, ndim >= 3 ? zoom(3) : 1];
  const affineRas: Affine = [0, 1, 2].map((r) => {
    const row = [0, 0, 0, -((dims[r]! - 1) / 2) * z[r]!];
    row[r] = z[r]!;
    return row.map((v) => (Object.is(v, -0) ? 0 : v));
  });
  affineRas.push([0, 0, 0, 1]);
  return { voxels, dims, affineRas, orientationUnknown: true };
}

const NRRD_TYPES: Record<string, Parameters<typeof readTyped>[3]> = {
  'signed char': 'i8',
  int8: 'i8',
  int8_t: 'i8',
  uchar: 'u8',
  'unsigned char': 'u8',
  uint8: 'u8',
  uint8_t: 'u8',
  short: 'i16',
  'short int': 'i16',
  'signed short': 'i16',
  'signed short int': 'i16',
  int16: 'i16',
  int16_t: 'i16',
  ushort: 'u16',
  'unsigned short': 'u16',
  'unsigned short int': 'u16',
  uint16: 'u16',
  uint16_t: 'u16',
  int: 'i32',
  'signed int': 'i32',
  int32: 'i32',
  int32_t: 'i32',
  uint: 'u32',
  'unsigned int': 'u32',
  uint32: 'u32',
  uint32_t: 'u32',
  float: 'f32',
  double: 'f64',
};
const KIND_SIZE: Record<string, number> = { u8: 1, i8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, f64: 8 };

function parseVector(s: string): number[] | null {
  const m = s.trim().match(/^\(([^)]*)\)$/);
  if (!m) return null;
  return m[1]!.split(',').map((x) => Number(x.trim()));
}

/** Decode an attached-header NRRD (.nrrd), raw or gzip encoded. */
export async function readNrrd(bytes: Uint8Array): Promise<ScalarVolume> {
  // Header ends at the first blank line.
  let end = -1;
  let dataStart = -1;
  for (let i = 0; i < Math.min(bytes.length - 1, 65536); i++) {
    if (bytes[i] === 0x0a && bytes[i + 1] === 0x0a) {
      end = i;
      dataStart = i + 2;
      break;
    }
    if (bytes[i] === 0x0a && bytes[i + 1] === 0x0d && bytes[i + 2] === 0x0a) {
      end = i;
      dataStart = i + 3;
      break;
    }
  }
  if (end < 0) throw new Error('NRRD header terminator not found');
  const header = new TextDecoder().decode(bytes.subarray(0, end));
  const lines = header.split(/\r?\n/);
  if (!lines[0]?.startsWith('NRRD')) throw new Error('Not a NRRD file');
  const f: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    if (line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).replace(/^=/, '').trim();
    f[key] = value;
  }
  if (f['data file'] || f['datafile']) {
    throw new Error('Detached NRRD (.nhdr + data file) is not supported; save as a single .nrrd.');
  }
  const kind = NRRD_TYPES[(f['type'] ?? '').toLowerCase()];
  if (!kind) throw new Error(`Unsupported NRRD type "${f['type']}"`);
  const sizes = (f['sizes'] ?? '').split(/\s+/).filter(Boolean).map(Number);
  if (sizes.length < 2 || sizes.length > 4 || (sizes.length === 4 && sizes[3] !== 1)) {
    throw new Error('Only 2D/3D scalar NRRD volumes are supported');
  }
  const dims: Vec3 = [sizes[0]!, sizes[1]!, sizes[2] ?? 1];
  const encoding = (f['encoding'] ?? 'raw').toLowerCase();
  let data = bytes.subarray(dataStart);
  if (encoding === 'gzip' || encoding === 'gz') data = await gunzip(data);
  else if (encoding !== 'raw') throw new Error(`Unsupported NRRD encoding "${encoding}"`);
  const le = (f['endian'] ?? 'little').toLowerCase() !== 'big';
  const count = dims[0] * dims[1] * dims[2];
  if (count * KIND_SIZE[kind]! > data.length) throw new Error('NRRD data is truncated');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const voxels = readTyped(view, 0, count, kind, le);

  // Affine in the declared space, then converted to RAS.
  let cols: number[][];
  const dirs = f['space directions'];
  if (dirs) {
    const parts = dirs.match(/\([^)]*\)|none/g) ?? [];
    cols = parts.filter((p) => p !== 'none').map((p) => parseVector(p) ?? [0, 0, 0]);
  } else {
    const sp = (f['spacings'] ?? '1 1 1').split(/\s+/).map((x) => Number(x) || 1);
    cols = [
      [sp[0] ?? 1, 0, 0],
      [0, sp[1] ?? 1, 0],
      [0, 0, sp[2] ?? 1],
    ];
  }
  while (cols.length < 3) cols.push([0, 0, 1]);
  const origin = parseVector(f['space origin'] ?? '(0,0,0)') ?? [0, 0, 0];
  const space = (f['space'] ?? 'right-anterior-superior').toLowerCase();
  const lps = space === 'lps' || space === 'left-posterior-superior';
  const las = space === 'las' || space === 'left-anterior-superior';
  const flip = [lps || las ? -1 : 1, lps ? -1 : 1, 1];
  const fix = (v: number) => (Object.is(v, -0) ? 0 : v);
  const affineRas: Affine = [0, 1, 2].map((r) => [
    fix(cols[0]![r]! * flip[r]!),
    fix(cols[1]![r]! * flip[r]!),
    fix(cols[2]![r]! * flip[r]!),
    fix((origin[r] ?? 0) * flip[r]!),
  ]);
  affineRas.push([0, 0, 0, 1]);
  return { voxels, dims, affineRas };
}

/** Dispatch on file name. */
export async function readVolumeFile(name: string, bytes: Uint8Array): Promise<ScalarVolume> {
  const n = name.toLowerCase();
  if (n.endsWith('.nii') || n.endsWith('.nii.gz')) return readNifti(bytes);
  if (n.endsWith('.nrrd')) return readNrrd(bytes);
  if (n.endsWith('.nhdr')) {
    throw new Error('Detached NRRD (.nhdr + data file) is not supported; save as a single .nrrd.');
  }
  throw new Error(`Unsupported volume format: ${name}. Use DICOM, NIfTI (.nii/.nii.gz) or NRRD (.nrrd).`);
}
