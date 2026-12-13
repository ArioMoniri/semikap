import { describe, expect, it } from 'vitest';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import { segReferenceProblem } from '../src/lib/datasets/seg-reference';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { AXIAL, segFile } from './fixtures/dicom-seg-file';

/**
 * Issue #174: DICOM-SEG references read by their own type rule and placed by
 * the position of each frame, never by frame order. Tiny made-up volumes
 * (a few voxels) with hand-computed ground truth: unit tests only, as the
 * real images rule allows. The round trip on the real CTs is in
 * e2e/seg-reference.spec.ts.
 */

/** The open series in these tests: 3 columns × 2 rows × 4 slices, axial, 0.5 × 0.8 mm pixels, 2 mm apart, from z = 10. */
const OPEN: VolumeGeometry = {
  dims: [3, 2, 4],
  spacing: [0.5, 0.8, 2],
  origin: [-1, -2, 10],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};
/** ImagePositionPatient of slice k of OPEN. */
const at = (k: number) => [-1, -2, 10 + 2 * k];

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
      'This DICOM-SEG gives no slice positions, so it cannot be placed on the image.'
    );
  });

  it('no slice positions, open series of the same size: refused, not placed by Dimension Index Values (review M3)', () => {
    // Index numbers can count from either end, so placing by them could flip the slices.
    expect(() =>
      readDicomSeg(
        segFile({
          type: 'BINARY',
          frames: [
            { segment: 1, div: [1, 4], pixels: B },
            { segment: 1, div: [1, 1], pixels: A },
          ],
        }),
        OPEN
      )
    ).toThrow('This DICOM-SEG gives no slice positions, so it cannot be placed on the image.');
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
