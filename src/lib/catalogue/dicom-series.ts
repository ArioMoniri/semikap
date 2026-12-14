/**
 * A CT series read from its DICOM files into a volume, for catalogue cases
 * (#192, S9; v0.16.2 handed the files to the viewer, which the batch run does
 * not use). Uncompressed little-endian slices only, which is how the
 * catalogue's IDC collections are stored. Slices are placed by their own
 * positions (sorted along the slice normal), never by file order; a series
 * that is not one evenly spaced stack is refused.
 *
 * The voxels are as the viewer and the batch run read a NIfTI file: x fastest
 * (columns), then rows, then slices, rescale applied, with the voxel-to-RAS
 * affine. `geometry` is the same grid in LPS, for placing a DICOM-SEG on it.
 * Pure: no I/O.
 */

import * as dcmjsDefault from 'dcmjs';
import { affineRasToLps, cross, dot, geometryFromImagePlanes, geometryToAffine, normalize, sliceSpacingWarning, type ImagePlane, type Vec3, type VolumeGeometry } from '../ohif/geometry';
import type { ScalarVolume, ScalarVoxels } from '../ohif/volume-readers';

interface DcmjsRead {
  data: {
    DicomMessage: { readFile(buffer: ArrayBuffer): { dict: Record<string, unknown>; meta?: Record<string, unknown> } };
    DicomMetaDictionary: { naturalizeDataset(dataset: Record<string, unknown>): Record<string, unknown> };
  };
}
const dcmjs = dcmjsDefault as unknown as DcmjsRead;

const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const IMPLICIT_LE = '1.2.840.10008.1.2';

export interface DicomSeriesVolume extends ScalarVolume {
  /** The same grid in LPS (VolumeGeometry convention). */
  geometry: VolumeGeometry;
}

interface Slice {
  plane: ImagePlane;
  acquisition: number | null;
  pixels: Uint8Array;
  bits: number;
  signed: boolean;
  slope: number;
  intercept: number;
}

const num = (v: unknown, fallback = NaN): number => {
  const n = typeof v === 'number' ? v : Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) ? n : fallback;
};
const nums = (v: unknown): number[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\\') : v === undefined || v === null ? [] : [v]).map(Number);

function pixelBytes(v: unknown): Uint8Array | null {
  const one = Array.isArray(v) ? v[0] : v;
  if (one instanceof ArrayBuffer) return new Uint8Array(one);
  if (ArrayBuffer.isView(one)) return new Uint8Array(one.buffer, one.byteOffset, one.byteLength);
  return null;
}

function readSlice(bytes: Uint8Array): Slice | null {
  let dict: Record<string, unknown>;
  let meta: Record<string, unknown>;
  try {
    const parsed = dcmjs.data.DicomMessage.readFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    dict = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.dict);
    meta = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.meta ?? {});
  } catch {
    throw new Error('A file of this CT series could not be read as DICOM.');
  }
  // Not an image (e.g. a report in the series): left out.
  if (dict.PixelData === undefined) return null;
  const ts = typeof meta.TransferSyntaxUID === 'string' ? meta.TransferSyntaxUID : EXPLICIT_LE;
  if (ts !== EXPLICIT_LE && ts !== IMPLICIT_LE) throw new Error('This CT series is compressed, which the catalogue reader does not read.');
  const rows = num(dict.Rows);
  const columns = num(dict.Columns);
  const bits = num(dict.BitsAllocated);
  const samples = num(dict.SamplesPerPixel, 1);
  const frames = num(dict.NumberOfFrames, 1);
  const position = nums(dict.ImagePositionPatient);
  const orientation = nums(dict.ImageOrientationPatient);
  const spacing = nums(dict.PixelSpacing);
  if (!(rows > 0 && columns > 0) || samples !== 1 || frames !== 1 || (bits !== 16 && bits !== 8)) {
    throw new Error('A slice of this CT series is not a single-frame greyscale image.');
  }
  if (position.length < 3 || orientation.length < 6 || spacing.length < 2 || [...position, ...orientation, ...spacing].some((x) => !Number.isFinite(x))) {
    throw new Error('A slice of this CT series does not say where it lies.');
  }
  const pixels = pixelBytes(dict.PixelData);
  if (!pixels || pixels.length < rows * columns * (bits / 8)) throw new Error('A slice of this CT series is cut short.');
  const acq = num(dict.AcquisitionNumber);
  return {
    plane: {
      imagePositionPatient: position.slice(0, 3) as Vec3,
      rowCosines: orientation.slice(0, 3) as Vec3,
      columnCosines: orientation.slice(3, 6) as Vec3,
      // DICOM Pixel Spacing is [between rows, between columns].
      rowPixelSpacing: spacing[0]!,
      columnPixelSpacing: spacing[1]!,
      rows,
      columns,
    },
    acquisition: Number.isFinite(acq) ? acq : null,
    pixels,
    bits,
    signed: num(dict.PixelRepresentation, 0) === 1,
    slope: num(dict.RescaleSlope, 1),
    intercept: num(dict.RescaleIntercept, 0),
  };
}

const close = (a: readonly number[], b: readonly number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

/**
 * The CT volume of these files. With `acquisition`, only the slices of that
 * Acquisition Number (a multi-phase series holds several at the same positions).
 */
export function readDicomCtSeries(files: ReadonlyArray<{ bytes: Uint8Array }>, opts: { acquisition?: number } = {}): DicomSeriesVolume {
  let slices = files.map((f) => readSlice(f.bytes)).filter((s): s is Slice => s !== null);
  if (opts.acquisition !== undefined) {
    slices = slices.filter((s) => s.acquisition === opts.acquisition);
    if (slices.length === 0) throw new Error(`This CT series has no slices of acquisition ${opts.acquisition}.`);
  }
  if (slices.length < 2) throw new Error('This CT series has fewer than two slices.');
  const first = slices[0]!.plane;
  for (const s of slices) {
    const p = s.plane;
    if (p.rows !== first.rows || p.columns !== first.columns || !close(p.rowCosines, first.rowCosines, 1e-4) || !close(p.columnCosines, first.columnCosines, 1e-4) || !close([p.rowPixelSpacing, p.columnPixelSpacing], [first.rowPixelSpacing, first.columnPixelSpacing], 1e-4)) {
      throw new Error('The slices of this CT series differ in size or orientation, so they are not one volume.');
    }
  }
  const normal = normalize(cross(first.rowCosines, first.columnCosines));
  slices.sort((a, b) => dot(a.plane.imagePositionPatient, normal) - dot(b.plane.imagePositionPatient, normal));
  for (let k = 1; k < slices.length; k++) {
    const d = dot(slices[k]!.plane.imagePositionPatient, normal) - dot(slices[k - 1]!.plane.imagePositionPatient, normal);
    if (d < 1e-3) throw new Error('This CT series has two slices at one position (several acquisitions?), so it is not one volume.');
  }
  if (sliceSpacingWarning(slices.map((s) => s.plane.imagePositionPatient))) throw new Error('The slices of this CT series are not evenly spaced (a slice is missing?), so it is not one volume.');

  const geometry = geometryFromImagePlanes(slices.map((s) => s.plane));
  const plane = first.rows * first.columns;
  const n = plane * slices.length;
  // Int16 holds CT in Hounsfield units exactly; anything else is kept as float.
  const integral = slices.every((s) => s.slope === 1 && Number.isInteger(s.intercept));
  let voxels: ScalarVoxels = integral ? new Int16Array(n) : new Float32Array(n);
  let fits = true;
  slices.forEach((s, k) => {
    const view = new DataView(s.pixels.buffer, s.pixels.byteOffset, s.pixels.byteLength);
    const base = k * plane;
    for (let i = 0; i < plane; i++) {
      const raw = s.bits === 16 ? (s.signed ? view.getInt16(2 * i, true) : view.getUint16(2 * i, true)) : s.signed ? view.getInt8(i) : view.getUint8(i);
      const v = raw * s.slope + s.intercept;
      if (integral && (v < -32768 || v > 32767)) fits = false;
      voxels[base + i] = v;
    }
  });
  if (!fits) {
    // Values past int16: read again as float.
    voxels = new Float32Array(n);
    slices.forEach((s, k) => {
      const view = new DataView(s.pixels.buffer, s.pixels.byteOffset, s.pixels.byteLength);
      for (let i = 0; i < plane; i++) voxels[k * plane + i] = (s.bits === 16 ? (s.signed ? view.getInt16(2 * i, true) : view.getUint16(2 * i, true)) : view.getUint8(i)) * s.slope + s.intercept;
    });
  }
  return { voxels, dims: [...geometry.dims] as Vec3, affineRas: affineRasToLps(geometryToAffine(geometry)), geometry };
}
