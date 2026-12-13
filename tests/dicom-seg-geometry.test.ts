import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import { segReferenceProblem } from '../src/lib/datasets/seg-reference';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';

/**
 * Issue #174: DICOM-SEG references read by their own type rule and placed by
 * the position of each frame, never by frame order. Tiny made-up volumes
 * (a few voxels) with hand-computed ground truth: unit tests only, as the
 * real images rule allows. The round trip on the real CTs is in
 * e2e/seg-reference.spec.ts.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;
const SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.4';
const LABELMAP_SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.7';

/** The open series in these tests: 3 columns × 2 rows × 4 slices, axial, 0.5 × 0.8 mm pixels, 2 mm apart, from z = 10. */
const OPEN: VolumeGeometry = {
  dims: [3, 2, 4],
  spacing: [0.5, 0.8, 2],
  origin: [-1, -2, 10],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};
const AXIAL = [1, 0, 0, 0, 1, 0];
/** ImagePositionPatient of slice k of OPEN. */
const at = (k: number) => [-1, -2, 10 + 2 * k];

interface Frame {
  /** Segment number (BINARY / FRACTIONAL); left out for LABELMAP. */
  segment?: number;
  /** Image Position (Patient); undefined leaves the plane position out. */
  position?: number[];
  /** Per-frame orientation, overriding the shared one. */
  orientation?: number[];
  /** Dimension Index Values, written as given (they may disagree with the positions). */
  div?: number[];
  /** Row-major pixel values, rows × columns. */
  pixels: number[];
}

interface SegSpec {
  type: 'BINARY' | 'FRACTIONAL' | 'LABELMAP';
  bits?: 1 | 8 | 16;
  maxFractional?: number;
  rows?: number;
  columns?: number;
  frames: Frame[];
  segments?: Array<{ number: number; label: string }>;
  pixelSpacing?: number[];
  spacingBetweenSlices?: number;
  sharedOrientation?: number[] | null;
  referencedSeries?: string;
  frameOfReference?: string;
  /** RLE Lossless, one fragment per frame (what OHIF's export writes). */
  rle?: boolean;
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
function rleFrame(values: number[], bits: number): ArrayBuffer {
  const per = bits / 8;
  const segments = Array.from({ length: per }, (_, s) => packBits(values.map((v) => (v >> (8 * (per - 1 - s))) & 0xff)));
  const header = new DataView(new ArrayBuffer(64));
  header.setUint32(0, per, true);
  let off = 64;
  segments.forEach((seg, s) => {
    header.setUint32(4 + 4 * s, off, true);
    off += seg.length;
  });
  const out = new Uint8Array(off);
  out.set(new Uint8Array(header.buffer), 0);
  let o = 64;
  for (const seg of segments) {
    out.set(seg, o);
    o += seg.length;
  }
  return out.buffer;
}

function pack(spec: SegSpec, bits: number): ArrayBuffer {
  const values = spec.frames.flatMap((f) => f.pixels);
  if (bits === 1) {
    const out = new Uint8Array(Math.ceil(values.length / 8));
    values.forEach((v, i) => {
      if (v) out[i >> 3]! |= 1 << (i & 7);
    });
    return out.buffer;
  }
  if (bits === 16) return new Uint16Array(values).buffer;
  return new Uint8Array(values).buffer;
}

/** A DICOM-SEG Part-10 file written with dcmjs, as an outside tool would write it. */
function segFile(spec: SegSpec): Uint8Array {
  const bits = spec.bits ?? (spec.type === 'BINARY' ? 1 : 8);
  const labelmap = spec.type === 'LABELMAP';
  const sop = labelmap ? LABELMAP_SEG_STORAGE : SEG_STORAGE;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: sop,
    MediaStorageSOPInstanceUID: '2.25.1',
    TransferSyntaxUID: spec.rle ? '1.2.840.10008.1.2.5' : '1.2.840.10008.1.2.1',
    ImplementationClassUID: '2.25.2',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  const pixelMeasures: Record<string, unknown> = { PixelSpacing: spec.pixelSpacing ?? [0.8, 0.5], SliceThickness: 2 };
  if (spec.spacingBetweenSlices !== undefined) pixelMeasures.SpacingBetweenSlices = spec.spacingBetweenSlices;
  const shared: Record<string, unknown> = { PixelMeasuresSequence: [pixelMeasures] };
  if (spec.sharedOrientation !== null) shared.PlaneOrientationSequence = [{ ImageOrientationPatient: spec.sharedOrientation ?? AXIAL }];
  const segments = spec.segments ?? [{ number: 1, label: 'one' }];
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    SOPClassUID: sop,
    SOPInstanceUID: '2.25.1',
    SeriesInstanceUID: '2.25.3',
    StudyInstanceUID: '2.25.4',
    FrameOfReferenceUID: spec.frameOfReference ?? '2.25.6',
    Modality: 'SEG',
    Rows: spec.rows ?? 2,
    Columns: spec.columns ?? 3,
    NumberOfFrames: spec.frames.length,
    BitsAllocated: bits,
    BitsStored: bits,
    HighBit: bits - 1,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    PixelRepresentation: 0,
    SegmentationType: spec.type,
    ...(spec.type === 'FRACTIONAL'
      ? { SegmentationFractionalType: 'PROBABILITY', MaximumFractionalValue: spec.maxFractional ?? 255 }
      : {}),
    ReferencedSeriesSequence: [{ SeriesInstanceUID: spec.referencedSeries ?? '2.25.5', ReferencedInstanceSequence: [] }],
    SegmentSequence: segments.map((s) => ({ SegmentNumber: s.number, SegmentLabel: s.label, SegmentAlgorithmType: 'MANUAL' })),
    SharedFunctionalGroupsSequence: [shared],
    PerFrameFunctionalGroupsSequence: spec.frames.map((f) => ({
      ...(f.segment !== undefined ? { SegmentIdentificationSequence: [{ ReferencedSegmentNumber: f.segment }] } : {}),
      ...(f.div ? { FrameContentSequence: [{ DimensionIndexValues: f.div }] } : {}),
      ...(f.position ? { PlanePositionSequence: [{ ImagePositionPatient: f.position }] } : {}),
      ...(f.orientation ? { PlaneOrientationSequence: [{ ImageOrientationPatient: f.orientation }] } : {}),
    })),
    PixelData: spec.rle ? spec.frames.map((f) => rleFrame(f.pixels, bits)) : [pack(spec, bits)],
    _vrMap: { PixelData: bits === 16 ? 'OW' : 'OB' },
  });
  return new Uint8Array(dict.write());
}

/** Labels of slice k of a mask on OPEN (3 × 2 per slice). */
const slice = (mask: ArrayLike<number>, k: number) => Array.from(mask).slice(6 * k, 6 * k + 6);
const EMPTY = [0, 0, 0, 0, 0, 0];
const A = [1, 0, 0, 0, 1, 1];
const B = [0, 1, 1, 0, 0, 0];

describe('DICOM-SEG reference: each Segmentation Type by its own rule', () => {
  it('BINARY, 1 bit packed across frames', () => {
    const out = readDicomSeg(
      segFile({ type: 'BINARY', frames: [0, 1, 2, 3].map((k) => ({ segment: 1, position: at(k), pixels: k % 2 ? B : A })) }),
      OPEN
    );
    expect(out.dims).toEqual([3, 2, 4]);
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([A, B, A, B]);
  });

  it('LABELMAP, 8 bit (what OHIF and TAMIAS export): the value is the segment number', () => {
    // Read as FRACTIONAL before #174, so values 1 and 2 came out empty.
    const out = readDicomSeg(
      segFile({
        type: 'LABELMAP',
        segments: [
          { number: 1, label: 'vessel' },
          { number: 2, label: 'nidus' },
        ],
        frames: [0, 1, 2, 3].map((k) => ({ position: at(k), pixels: [k === 1 ? 2 : 1, 0, 0, 0, 0, k === 3 ? 2 : 0] })),
      }),
      OPEN
    );
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([
      [1, 0, 0, 0, 0, 0],
      [2, 0, 0, 0, 0, 0],
      [1, 0, 0, 0, 0, 0],
      [1, 0, 0, 0, 0, 2],
    ]);
    expect(out.segmentNames).toEqual({ 1: 'vessel', 2: 'nidus' });
  });

  it('LABELMAP, 8 bit, RLE-compressed (the Transfer Syntax of TAMIAS exports)', () => {
    const out = readDicomSeg(
      segFile({
        type: 'LABELMAP',
        rle: true,
        frames: [
          { position: at(2), pixels: [0, 0, 0, 0, 1, 1] },
          { position: at(0), pixels: [1, 1, 1, 0, 0, 3] },
        ],
      }),
      OPEN
    );
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([[1, 1, 1, 0, 0, 3], EMPTY, [0, 0, 0, 0, 1, 1], EMPTY]);
  });

  it('LABELMAP, 16 bit, RLE-compressed', () => {
    const out = readDicomSeg(segFile({ type: 'LABELMAP', bits: 16, rle: true, frames: [{ position: at(1), pixels: [0, 9, 9, 9, 0, 200] }] }), OPEN);
    expect(slice(out.mask, 1)).toEqual([0, 9, 9, 9, 0, 200]);
  });

  it('LABELMAP, 16 bit', () => {
    const out = readDicomSeg(segFile({ type: 'LABELMAP', bits: 16, frames: [{ position: at(0), pixels: [0, 7, 0, 0, 0, 0] }] }), OPEN);
    expect(slice(out.mask, 0)).toEqual([0, 7, 0, 0, 0, 0]);
  });

  it('BINARY written 8 bits per pixel: any value above 0 is in the segment', () => {
    const out = readDicomSeg(segFile({ type: 'BINARY', bits: 8, frames: [{ segment: 1, position: at(2), pixels: [1, 0, 0, 0, 0, 1] }] }), OPEN);
    expect(slice(out.mask, 2)).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it('FRACTIONAL keeps values at or above half the Maximum Fractional Value', () => {
    const out = readDicomSeg(
      segFile({ type: 'FRACTIONAL', maxFractional: 100, frames: [{ segment: 4, position: at(0), pixels: [50, 49, 100, 0, 51, 1] }] }),
      OPEN
    );
    expect(slice(out.mask, 0)).toEqual([4, 0, 4, 0, 4, 0]);
    const def = readDicomSeg(segFile({ type: 'FRACTIONAL', frames: [{ segment: 1, position: at(0), pixels: [128, 127, 255, 0, 0, 0] }] }), OPEN);
    expect(slice(def.mask, 0)).toEqual([1, 0, 1, 0, 0, 0]);
  });
});

describe('DICOM-SEG reference: frames placed by their own position', () => {
  it('frames out of order land on their slices (the Dimension Index Values say otherwise)', () => {
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        frames: [
          { segment: 1, position: at(3), div: [1, 1], pixels: B },
          { segment: 1, position: at(0), div: [1, 2], pixels: A },
          { segment: 1, position: at(2), div: [1, 3], pixels: [0, 0, 0, 0, 0, 1] },
          { segment: 1, position: at(1), div: [1, 4], pixels: [1, 0, 0, 0, 0, 0] },
        ],
      }),
      OPEN
    );
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([A, [1, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 1], B]);
  });

  it('frames left out (empty slices) are empty, not an error', () => {
    // Slices 0 and 3 only: 6 mm apart, three steps of the open series.
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        frames: [
          { segment: 1, position: at(3), pixels: B },
          { segment: 1, position: at(0), pixels: A },
        ],
      }),
      OPEN
    );
    expect(out.dims).toEqual([3, 2, 4]);
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([A, EMPTY, EMPTY, B]);
  });

  it('frames left out with Spacing Between Slices in the file, and no open series', () => {
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        spacingBetweenSlices: 2,
        frames: [
          { segment: 1, position: at(2), pixels: B },
          { segment: 1, position: at(0), pixels: A },
        ],
      })
    );
    expect(out.dims).toEqual([3, 2, 3]);
    expect([0, 1, 2].map((k) => slice(out.mask, k))).toEqual([A, EMPTY, B]);
    expect(out.spacing).toEqual([0.5, 0.8, 2]);
  });

  it('two segments in one file, mapped by Segment Number to label values, with their names', () => {
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        segments: [
          { number: 1, label: 'liver' },
          { number: 2, label: ' tumour ' },
        ],
        frames: [
          { segment: 2, position: at(1), pixels: B },
          { segment: 1, position: at(1), pixels: A },
          { segment: 1, position: at(0), pixels: A },
        ],
      }),
      OPEN
    );
    expect(slice(out.mask, 0)).toEqual(A);
    expect(slice(out.mask, 1)).toEqual([1, 2, 2, 0, 1, 1]);
    expect(slice(out.mask, 2)).toEqual(EMPTY);
    expect(out.segmentNames).toEqual({ 1: 'liver', 2: 'tumour' });
  });

  it('a SEG stored in the other slice order (feet first) is resampled onto the open grid', () => {
    // The open series runs head to feet: slice 0 at z = 16.
    const headFirst: VolumeGeometry = { ...OPEN, origin: [-1, -2, 16], direction: [1, 0, 0, 0, 1, 0, 0, 0, -1] };
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        frames: [
          { segment: 1, position: at(0), pixels: A },
          { segment: 1, position: at(1), pixels: B },
        ],
      }),
      headFirst
    );
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([EMPTY, EMPTY, B, A]);
  });

  it('a SEG with its rows and columns turned: each pixel lands on its own patient position', () => {
    // The SEG's rows run along x and its columns along y: 2 columns × 3 rows.
    // Pixel (row r, column c) is at x = -1 + 0.5 r, y = -2 + 0.8 c.
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        rows: 3,
        columns: 2,
        pixelSpacing: [0.5, 0.8],
        sharedOrientation: [0, 1, 0, 1, 0, 0],
        frames: [{ segment: 1, position: at(0), pixels: [1, 0, 0, 0, 0, 1] }],
      }),
      OPEN
    );
    // (r 0, c 0) → open (i 0, j 0); (r 2, c 1) → open (i 2, j 1).
    expect(slice(out.mask, 0)).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it('per-frame orientation is used when the shared group has none', () => {
    const out = readDicomSeg(
      segFile({ type: 'BINARY', sharedOrientation: null, frames: [{ segment: 1, position: at(1), orientation: AXIAL, pixels: A }] }),
      OPEN
    );
    expect(slice(out.mask, 1)).toEqual(A);
  });
});

describe('DICOM-SEG reference: refused when it cannot be placed', () => {
  it('no slice positions and no open series: refused with one sentence', () => {
    expect(() => readDicomSeg(segFile({ type: 'BINARY', frames: [{ segment: 1, div: [1, 1], pixels: A }] }))).toThrow(
      /^This DICOM-SEG gives no slice positions/
    );
  });

  it('no slice positions, open series of the same size: placed by Dimension Index Values, and it says so', () => {
    const out = readDicomSeg(
      segFile({
        type: 'BINARY',
        frames: [
          { segment: 1, div: [1, 4], pixels: B },
          { segment: 1, div: [1, 1], pixels: A },
        ],
      }),
      OPEN
    );
    expect([0, 1, 2, 3].map((k) => slice(out.mask, k))).toEqual([A, EMPTY, EMPTY, B]);
    expect(out.note).toMatch(/no slice positions/);
  });

  it('frames in different orientations are refused', () => {
    expect(() =>
      readDicomSeg(
        segFile({
          type: 'BINARY',
          sharedOrientation: null,
          frames: [
            { segment: 1, position: at(0), orientation: AXIAL, pixels: A },
            { segment: 1, position: at(1), orientation: [1, 0, 0, 0, 0, -1], pixels: A },
          ],
        }),
        OPEN
      )
    ).toThrow(/not all in one plane/);
  });

  it('slices that are not evenly spaced are refused', () => {
    expect(() =>
      readDicomSeg(
        segFile({
          type: 'BINARY',
          frames: [
            { segment: 1, position: [-1, -2, 10], pixels: A },
            { segment: 1, position: [-1, -2, 12], pixels: A },
            { segment: 1, position: [-1, -2, 15], pixels: A },
          ],
        })
      )
    ).toThrow(/not evenly spaced/);
  });

  it('a SEG of another series is refused before it is read (#171)', () => {
    const bytes = segFile({ type: 'LABELMAP', referencedSeries: '2.25.77', frames: [{ position: at(0), pixels: A }] });
    expect(segReferenceProblem(bytes, { seriesInstanceUID: '2.25.5' })).toMatch(/^This DICOM-SEG was made for another series/);
    expect(segReferenceProblem(bytes, { seriesInstanceUID: '2.25.77', frameOfReferenceUID: '2.25.8' })).toMatch(/another frame of reference/);
    expect(segReferenceProblem(bytes, { seriesInstanceUID: '2.25.77', frameOfReferenceUID: '2.25.6' })).toBeNull();
  });
});
