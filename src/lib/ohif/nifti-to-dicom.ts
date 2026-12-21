/**
 * NIfTI / NRRD volume → in-memory DICOM series, so OHIF (DICOM-only) can
 * display it. Nothing is written to disk or sent anywhere: the Part-10 bytes
 * become same-origin blob: URLs listed in a DICOM-JSON manifest.
 *
 * Display order: OHIF's default (stack) viewport draws a slice as stored,
 * column index left to right and row index top to bottom, and derives its
 * camera and orientation markers from ImageOrientationPatient. The voxels
 * are therefore first reordered (a pure permutation / flip, see
 * {@link displayVolume}) so the stored rows and columns follow the
 * radiological convention a scanner writes: axial slices with patient left
 * to the right of the column index and posterior down the rows (A at the
 * top, patient's right on screen left), coronal L / I, sagittal P / I. The
 * slice axis stays the file's own. The source file's grid is kept separately
 * (LocalStudy.sourceVolumes) and every voxel mapping goes through the
 * affines, so models, masks and exports are unaffected by the reorder.
 *
 * Geometry: the (reordered) affine (voxel → RAS) is flipped to DICOM LPS, then
 *   ImageOrientationPatient = unit(i column), unit(j column)
 *   PixelSpacing            = [|j column|, |i column|]   (row, column)
 *   ImagePositionPatient_k  = affine · (0, 0, k)
 * Intensities are stored as 16-bit integers; float data or out-of-range
 * integers get a RescaleSlope/RescaleIntercept so modality values survive.
 */

import * as dcmjsNs from 'dcmjs';
import { randomUid } from './uids';
import { ORIENTATION_UNKNOWN_WARNING } from './orientation-note';
import { affineRasToLps, cross, dot, normalize, sliceGeometry, type Affine } from './geometry';
import type { ScalarVolume, ScalarVoxels } from './volume-readers';
import { axisCodes, reorientVolume, type AxisCode } from '../inference/orientation';

interface DcmjsWriter {
  data: {
    DicomMetaDictionary: {
      denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown>;
    };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}
const dcmjs = dcmjsNs as unknown as DcmjsWriter;

const CT_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.2';
const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4';
const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const IMPLEMENTATION_CLASS_UID = '2.25.80302813137786398554742050926734630921';

export type ConvertModality = 'CT' | 'MR';

export interface StorageChoice {
  signed: boolean;
  slope: number;
  intercept: number;
}

/** Pick 16-bit storage + rescale that represents `voxels` faithfully. */
export function chooseStorage(voxels: ScalarVoxels): StorageChoice {
  let min = Infinity;
  let max = -Infinity;
  let integer = true;
  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i]!;
    if (v < min) min = v;
    if (v > max) max = v;
    if (integer && !Number.isInteger(v)) integer = false;
  }
  if (!Number.isFinite(min)) return { signed: true, slope: 1, intercept: 0 };
  if (integer && min >= -32768 && max <= 32767) return { signed: true, slope: 1, intercept: 0 };
  if (integer && min >= 0 && max <= 65535) return { signed: false, slope: 1, intercept: 0 };
  const range = max - min;
  // DICOM DS values are limited to 16 characters: round before use so the
  // stored integers are computed with exactly the values written to the file.
  const slope = range > 0 ? Number((range / 65000).toPrecision(8)) : 1;
  const intercept = Number(((max + min) / 2).toPrecision(8));
  return { signed: true, slope, intercept };
}

/**
 * CT when the intensities look like Hounsfield units (air near -1000), or
 * when the file name says CT (8-bit or shifted CT exports have no negative
 * values); MR otherwise. The user can override it when opening the file.
 */
export function guessModality(voxels: ScalarVoxels, name = ''): ConvertModality {
  let min = Infinity;
  const step = Math.max(1, Math.floor(voxels.length / 20_000));
  for (let i = 0; i < voxels.length; i += step) if (voxels[i]! < min) min = voxels[i]!;
  if (min <= -500) return 'CT';
  const words = name.toLowerCase().replace(/\.(nii|nii\.gz|nrrd|nhdr|gz)$/g, '').split(/[^a-z0-9]+/);
  if (words.some((w) => w === 'ct' || w === 'cta' || w === 'cect' || w === 'ncct')) return 'CT';
  return 'MR';
}

/** DICOM ImageType value 3 from the slice normal (unit vector, LPS). */
function sliceOrientationType(normal: readonly number[]): 'AXIAL' | 'CORONAL' | 'SAGITTAL' | 'OBLIQUE' {
  const a = normal.map(Math.abs);
  const m = Math.max(a[0]!, a[1]!, a[2]!);
  if (m < 0.9) return 'OBLIQUE';
  return m === a[2] ? 'AXIAL' : m === a[1] ? 'CORONAL' : 'SAGITTAL';
}

/**
 * Voxel order a converted series is stored in (axis code, RAS letters): the
 * slice axis of the file, with the in-plane axes of the radiological
 * convention for that plane. Axial: i to patient left, j to posterior (A at
 * the top, R on screen left). Coronal: i to left, j to inferior (S at the
 * top, R on screen left). Sagittal: i to posterior, j to inferior (S at the
 * top, A on screen left). The same orders a scanner writes
 * (ImageOrientationPatient 1/0/0/0/1/0, 1/0/0/0/0/-1, 0/1/0/0/0/-1).
 */
export function displayAxisCode(affineRas: Affine): AxisCode {
  const k = axisCodes(affineRas)[2]!;
  if (k === 'S' || k === 'I') return `LP${k}`;
  if (k === 'A' || k === 'P') return `LI${k}`;
  return `PI${k}`;
}

/** True when {@link displayVolume} reorders the voxels of a volume with this affine. */
export function displayReorders(affineRas: Affine): boolean {
  return axisCodes(affineRas) !== displayAxisCode(affineRas);
}

/**
 * `vol` in display order ({@link displayAxisCode}): the same object when the
 * file is already in that order, otherwise a permuted / flipped copy of the
 * voxels (same array type, no interpolation) with the matching affine.
 */
export function displayVolume(vol: ScalarVolume): ScalarVolume {
  if (!displayReorders(vol.affineRas)) return vol;
  const Ctor = vol.voxels.constructor as new (n: number) => ScalarVoxels;
  const out = reorientVolume(vol, displayAxisCode(vol.affineRas), (n) => new Ctor(n));
  return { voxels: out.voxels as ScalarVoxels, dims: out.dims, affineRas: out.affineRas };
}

export interface ConvertOptions {
  /** Source file name; used as study/series description. */
  name: string;
  modality?: ConvertModality;
  patientName?: string;
  patientId?: string;
  /** UID generator (tests inject a deterministic one). */
  uid?: () => string;
  /** DICOM DA (YYYYMMDD) of the acquisition, when known; empty by default. */
  date?: string;
  /** Called after each slice is written: slices done, of all. */
  onSlice?: (done: number, total: number) => void;
}

/** Naturalized DICOM attributes (dcmjs naming). */
export type DicomMetadata = Record<string, unknown>;

export interface ConvertedInstance {
  /** Naturalized attributes without PixelData (for the DICOM-JSON manifest). */
  metadata: DicomMetadata;
  /** Part-10 file bytes. */
  bytes: Uint8Array<ArrayBuffer>;
}

export interface ConvertedSeries {
  studyInstanceUID: string;
  seriesInstanceUID: string;
  frameOfReferenceUID: string;
  instances: ConvertedInstance[];
}

const ds6 = (v: number) => {
  const r = Number(v.toFixed(6));
  return Object.is(r, -0) ? 0 : r;
};

export function volumeToDicomSeries(source: ScalarVolume, opts: ConvertOptions): ConvertedSeries {
  const uid = opts.uid ?? randomUid;
  const vol = displayVolume(source);
  const [nx, ny, nz] = vol.dims;
  const lps = affineRasToLps(vol.affineRas);
  const geo = sliceGeometry(lps, nz);
  const normal = cross(geo.rowCosines, geo.columnCosines);
  const modality = opts.modality ?? guessModality(vol.voxels, opts.name);
  const imageType = ['DERIVED', 'SECONDARY', sliceOrientationType(normalize(normal))];
  const storage = chooseStorage(vol.voxels);
  const studyInstanceUID = uid();
  const seriesInstanceUID = uid();
  const frameOfReferenceUID = uid();
  // NIfTI / NRRD record no acquisition date. Today's date would be shown as
  // the study date in the viewer overlay; DICOM allows these empty (type 2).
  const date = opts.date ?? '';
  const sopClassUID = modality === 'CT' ? CT_IMAGE_STORAGE : MR_IMAGE_STORAGE;
  const sliceSize = nx * ny;

  // Window from the data range. CT in Hounsfield units (air below zero)
  // gets a soft-tissue window; a "CT" whose values are all >= 0 is scaled
  // intensities (e.g. the CT_AVM example, 0 to 563), not HU, and a HU
  // window would show it saturated.
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < vol.voxels.length; i++) {
    const v = vol.voxels[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  // NaN ("no value", #218) is drawn as the background (#233): stored as the
  // image's lowest finite value, as models get it (inference/non-finite.ts).
  // Written as is it became 0, the middle of a float image's rescaled range,
  // drawn white at W400/L40. Finite voxels are stored as before; the volume
  // kept for models still has its NaN.
  const background = Number.isFinite(lo) ? Math.round((lo - storage.intercept) / storage.slope) : 0;
  let wc = 40;
  let ww = 400;
  if ((modality !== 'CT' || lo >= 0) && Number.isFinite(lo)) {
    wc = (lo + hi) / 2;
    ww = Math.max(1, hi - lo);
  }

  const instances: ConvertedInstance[] = [];
  for (let k = 0; k < nz; k++) {
    const sopInstanceUID = uid();
    const pos = geo.positions[k]!.map(ds6);
    const metadata: DicomMetadata = {
      SOPClassUID: sopClassUID,
      SOPInstanceUID: sopInstanceUID,
      StudyInstanceUID: studyInstanceUID,
      SeriesInstanceUID: seriesInstanceUID,
      FrameOfReferenceUID: frameOfReferenceUID,
      PatientName: opts.patientName ?? 'Anonymous',
      PatientID: opts.patientId ?? 'TAMIAS-LOCAL',
      StudyDate: date,
      SeriesDate: date,
      StudyTime: opts.date ? '000000' : '',
      StudyID: '1',
      AccessionNumber: '',
      StudyDescription: opts.name,
      SeriesDescription: opts.name,
      SeriesNumber: 1,
      InstanceNumber: k + 1,
      Modality: modality,
      Manufacturer: 'TAMIAS',
      ImageType: imageType,
      DerivationDescription: `Converted locally from ${opts.name} by TAMIAS`,
      ...(source.orientationUnknown ? { ImageComments: ORIENTATION_UNKNOWN_WARNING } : {}),
      BurnedInAnnotation: 'NO',
      ImagePositionPatient: pos,
      ImageOrientationPatient: [...geo.rowCosines, ...geo.columnCosines].map(ds6),
      PixelSpacing: geo.pixelSpacing.map(ds6),
      SliceThickness: ds6(geo.sliceThickness),
      SpacingBetweenSlices: ds6(geo.sliceThickness),
      SliceLocation: ds6(dot(pos, normal)),
      Rows: ny,
      Columns: nx,
      SamplesPerPixel: 1,
      PhotometricInterpretation: 'MONOCHROME2',
      BitsAllocated: 16,
      BitsStored: 16,
      HighBit: 15,
      PixelRepresentation: storage.signed ? 1 : 0,
      RescaleSlope: storage.slope,
      RescaleIntercept: storage.intercept,
      RescaleType: modality === 'CT' ? 'HU' : 'US',
      WindowCenter: ds6(wc),
      WindowWidth: ds6(ww),
      NumberOfFrames: 1,
    };

    const pixels = storage.signed ? new Int16Array(sliceSize) : new Uint16Array(sliceSize);
    const base = k * sliceSize;
    if (storage.slope === 1 && storage.intercept === 0) {
      for (let i = 0; i < sliceSize; i++) {
        const v = vol.voxels[base + i]!;
        pixels[i] = v === v ? v : background;
      }
    } else {
      for (let i = 0; i < sliceSize; i++) {
        const v = vol.voxels[base + i]!;
        pixels[i] = v === v ? Math.round((v - storage.intercept) / storage.slope) : background;
      }
    }

    const meta = {
      FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
      MediaStorageSOPClassUID: sopClassUID,
      MediaStorageSOPInstanceUID: sopInstanceUID,
      TransferSyntaxUID: EXPLICIT_VR_LE,
      ImplementationClassUID: IMPLEMENTATION_CLASS_UID,
      ImplementationVersionName: 'TAMIAS',
    };
    const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
    const { NumberOfFrames: _nf, ...fileAttrs } = metadata;
    dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
      ...fileAttrs,
      PixelData: [pixels.buffer],
      _vrMap: { PixelData: 'OW' },
    });
    const bytes = new Uint8Array(dict.write());
    instances.push({ metadata, bytes });
    opts.onSlice?.(k + 1, nz);
  }
  return { studyInstanceUID, seriesInstanceUID, frameOfReferenceUID, instances };
}
