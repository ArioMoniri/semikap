/**
 * DICOM-SEG files for tests, written with dcmjs as an outside tool would
 * write them (issue #174). Pixel values are given per frame; geometry,
 * transfer syntax and the damaged variants the reader must refuse are
 * options. Test helper only: no app code.
 */
import * as dcmjsNs from 'dcmjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;
const SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.4';
const LABELMAP_SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.7';
export const AXIAL = [1, 0, 0, 0, 1, 0];
export const RLE_LOSSLESS = '1.2.840.10008.1.2.5';

export interface SegFrameSpec {
  /** Segment number (BINARY / FRACTIONAL); left out for LABELMAP. */
  segment?: number;
  /** Image Position (Patient); undefined leaves the plane position out. */
  position?: number[];
  /** Per-frame orientation, overriding the shared one. */
  orientation?: number[];
  /** Per-frame Pixel Spacing (and Spacing Between Slices), overriding the shared ones. */
  pixelSpacing?: number[];
  spacingBetweenSlices?: number;
  /** Dimension Index Values, written as given (they may disagree with the positions). */
  div?: number[];
  /** Row-major pixel values, rows × columns. */
  pixels: ArrayLike<number>;
}

export interface SegSpec {
  type: 'BINARY' | 'FRACTIONAL' | 'LABELMAP';
  bits?: 1 | 8 | 16;
  maxFractional?: number;
  rows?: number;
  columns?: number;
  frames: SegFrameSpec[];
  segments?: Array<{ number: number; label: string }>;
  /** Shared Pixel Spacing [row spacing, column spacing]; null leaves the shared Pixel Measures out. */
  pixelSpacing?: number[] | null;
  spacingBetweenSlices?: number;
  sliceThickness?: number;
  sharedOrientation?: number[] | null;
  sharedPosition?: number[];
  /** null leaves the Referenced Series Sequence out. */
  referencedSeries?: string | null;
  frameOfReference?: string;
  /** RLE Lossless, one fragment per frame (what OHIF's export writes). */
  rle?: boolean;
  transferSyntax?: string;
  /** Replace the encoded pixel data (damaged files). */
  fragments?: ArrayBuffer[];
  rawPixel?: ArrayBuffer;
  /** Header values that disagree with the frames given. */
  numberOfFrames?: number;
}

/** PackBits: a replicate run for repeated bytes, literal runs otherwise (PS3.5 G.3.1). */
function packBits(bytes: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < bytes.length) {
    let run = 1;
    while (i + run < bytes.length && bytes[i + run] === bytes[i] && run < 128) run++;
    if (run >= 2) {
      out.push(257 - run, bytes[i]!);
      i += run;
      continue;
    }
    let lit = 1;
    while (i + lit < bytes.length && lit < 128 && bytes[i + lit] !== bytes[i + lit + 1]) lit++;
    out.push(lit - 1, ...bytes.slice(i, i + lit));
    i += lit;
  }
  return out;
}

/** One RLE frame: header with the segment offsets, then one segment per byte, most significant first. */
export function rleFrame(values: ArrayLike<number>, bits: number): Uint8Array {
  const per = bits / 8;
  const all = Array.from(values);
  const segments = Array.from({ length: per }, (_, s) => packBits(all.map((v) => (v >> (8 * (per - 1 - s))) & 0xff)));
  const header = new DataView(new ArrayBuffer(64));
  header.setUint32(0, per, true);
  let off = 64;
  segments.forEach((seg, s) => {
    header.setUint32(4 + 4 * s, off, true);
    off += seg.length;
  });
  const out = new Uint8Array(off + (off % 2));
  out.set(new Uint8Array(header.buffer), 0);
  let o = 64;
  for (const seg of segments) {
    out.set(seg, o);
    o += seg.length;
  }
  return out;
}

function pack(frames: SegFrameSpec[], bits: number): ArrayBuffer {
  const values = frames.flatMap((f) => Array.from(f.pixels));
  if (bits === 1) {
    const n = Math.ceil(values.length / 8);
    const out = new Uint8Array(n + (n % 2));
    values.forEach((v, i) => {
      if (v) out[i >> 3]! |= 1 << (i & 7);
    });
    return out.buffer;
  }
  if (bits === 16) return new Uint16Array(values).buffer;
  return new Uint8Array(values.length + (values.length % 2)).map((_, i) => values[i] ?? 0).buffer;
}

/** A DICOM-SEG Part-10 file. */
export function segFile(spec: SegSpec): Uint8Array {
  const bits = spec.bits ?? (spec.type === 'BINARY' ? 1 : 8);
  const sop = spec.type === 'LABELMAP' ? LABELMAP_SEG_STORAGE : SEG_STORAGE;
  const ts = spec.transferSyntax ?? (spec.rle ? RLE_LOSSLESS : '1.2.840.10008.1.2.1');
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: sop,
    MediaStorageSOPInstanceUID: '2.25.1',
    TransferSyntaxUID: ts,
    ImplementationClassUID: '2.25.2',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  const shared: Record<string, unknown> = {};
  if (spec.pixelSpacing !== null) {
    const pm: Record<string, unknown> = { PixelSpacing: spec.pixelSpacing ?? [0.8, 0.5] };
    if (spec.sliceThickness !== undefined) pm.SliceThickness = spec.sliceThickness;
    if (spec.spacingBetweenSlices !== undefined) pm.SpacingBetweenSlices = spec.spacingBetweenSlices;
    shared.PixelMeasuresSequence = [pm];
  }
  if (spec.sharedOrientation !== null) shared.PlaneOrientationSequence = [{ ImageOrientationPatient: spec.sharedOrientation ?? AXIAL }];
  if (spec.sharedPosition) shared.PlanePositionSequence = [{ ImagePositionPatient: spec.sharedPosition }];
  const segments = spec.segments ?? [{ number: 1, label: 'one' }];
  const pixel = spec.rawPixel
    ? spec.rawPixel
    : spec.fragments
      ? spec.fragments
      : spec.rle
        ? spec.frames.map((f) => {
            const e = rleFrame(f.pixels, bits);
            return e.buffer.slice(e.byteOffset, e.byteOffset + e.byteLength);
          })
        : [pack(spec.frames, bits)];
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    SOPClassUID: sop,
    SOPInstanceUID: '2.25.1',
    SeriesInstanceUID: '2.25.3',
    StudyInstanceUID: '2.25.4',
    FrameOfReferenceUID: spec.frameOfReference ?? '2.25.6',
    Modality: 'SEG',
    Rows: spec.rows ?? 2,
    Columns: spec.columns ?? 3,
    NumberOfFrames: spec.numberOfFrames ?? spec.frames.length,
    BitsAllocated: bits,
    BitsStored: bits,
    HighBit: bits - 1,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    PixelRepresentation: 0,
    SegmentationType: spec.type,
    ...(spec.type === 'FRACTIONAL' ? { SegmentationFractionalType: 'PROBABILITY', MaximumFractionalValue: spec.maxFractional ?? 255 } : {}),
    ...(spec.referencedSeries === null
      ? {}
      : { ReferencedSeriesSequence: [{ SeriesInstanceUID: spec.referencedSeries ?? '2.25.5', ReferencedInstanceSequence: [] }] }),
    SegmentSequence: segments.map((s) => ({ SegmentNumber: s.number, SegmentLabel: s.label, SegmentAlgorithmType: 'MANUAL' })),
    ...(Object.keys(shared).length ? { SharedFunctionalGroupsSequence: [shared] } : {}),
    PerFrameFunctionalGroupsSequence: spec.frames.map((f) => ({
      ...(f.segment !== undefined ? { SegmentIdentificationSequence: [{ ReferencedSegmentNumber: f.segment }] } : {}),
      ...(f.div ? { FrameContentSequence: [{ DimensionIndexValues: f.div }] } : {}),
      ...(f.position ? { PlanePositionSequence: [{ ImagePositionPatient: f.position }] } : {}),
      ...(f.orientation ? { PlaneOrientationSequence: [{ ImageOrientationPatient: f.orientation }] } : {}),
      ...(f.pixelSpacing
        ? {
            PixelMeasuresSequence: [
              { PixelSpacing: f.pixelSpacing, ...(f.spacingBetweenSlices !== undefined ? { SpacingBetweenSlices: f.spacingBetweenSlices } : {}) },
            ],
          }
        : {}),
    })),
    PixelData: pixel,
    _vrMap: { PixelData: bits === 16 ? 'OW' : 'OB' },
  });
  return new Uint8Array(dict.write(spec.rle ? { fragmentMultiframe: false } : {}));
}
