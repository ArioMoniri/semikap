import { describe, expect, it } from 'vitest';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { RLE_LOSSLESS, rleFrame, segFile, type SegFrameSpec } from './fixtures/dicom-seg-file';

/**
 * Review of PR #183 (issue #174): a DICOM-SEG reference is either placed as
 * an independent nearest-neighbour resampling places it, or refused with one
 * plain sentence. Tiny made-up grids with hand-checked ground truth (unit
 * tests only, as the real images rule allows); the same cases on the real
 * CTs are in tests/dicom-seg-real-ct.test.ts.
 */

const INCOMPLETE = 'This DICOM-SEG file is incomplete (its pixel data is cut short); copy or export it again.';
const DAMAGED = 'A compressed frame of this DICOM-SEG is damaged; copy or export it again.';

/** A 4 × 4 × 4 axial grid of 1 mm voxels at the origin. */
const T4: VolumeGeometry = { dims: [4, 4, 4], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

/**
 * Nearest-neighbour labels of an axial source grid at the voxel centres of
 * T4 (ties: floor(x + 0.5)). Written here, independent of the app.
 */
function nn(src: { dims: number[]; spacing: number[]; origin: number[] }, labels: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let k = 0; k < 4; k++)
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) {
        const u = Math.floor((i - src.origin[0]!) / src.spacing[0]! + 0.5);
        const w = Math.floor((j - src.origin[1]!) / src.spacing[1]! + 0.5);
        const z = Math.floor((k - src.origin[2]!) / src.spacing[2]! + 0.5);
        const inside = u >= 0 && w >= 0 && z >= 0 && u < src.dims[0]! && w < src.dims[1]! && z < src.dims[2]!;
        out.push(inside ? labels[u + src.dims[0]! * (w + src.dims[1]! * z)]! : 0);
      }
  return out;
}

/** A coarse SEG: 2 × 2 pixels of 2 mm, slices 2 mm apart, centred on 2 × 2 × 2 blocks of T4. */
const COARSE = { dims: [2, 2, 2], spacing: [2, 2, 2], origin: [0.5, 0.5, 0.5] };
const COARSE_LABELS = [1, 0, 0, 1, 0, 1, 0, 0];
const coarseFrames: SegFrameSpec[] = [
  { segment: 1, position: [0.5, 0.5, 0.5], pixels: COARSE_LABELS.slice(0, 4) },
  { segment: 1, position: [0.5, 0.5, 2.5], pixels: COARSE_LABELS.slice(4) },
];
const coarse = { type: 'BINARY' as const, rows: 2, columns: 2, pixelSpacing: [2, 2] };

const ones = (n: number) => Array.from({ length: n }, () => 1);
const fourByFour = { type: 'BINARY' as const, rows: 4, columns: 4, pixelSpacing: [1, 1] };
const at4 = (k: number) => [0, 0, k];

describe('H2: a SEG on a coarser grid is placed as nearest-neighbour resampling places it', () => {
  const expected = nn(COARSE, COARSE_LABELS);

  it('Spacing Between Slices given: it wins over the open series step', () => {
    const out = readDicomSeg(segFile({ ...coarse, spacingBetweenSlices: 2, frames: coarseFrames }), T4);
    expect(Array.from(out.mask)).toEqual(expected);
    expect(out.note ?? '').not.toMatch(/slice spacing/);
  });

  it('no Spacing Between Slices, every frame kept, other pixel size: the step is taken from the frame positions, and it says so', () => {
    const out = readDicomSeg(segFile({ ...coarse, frames: coarseFrames }), T4);
    expect(Array.from(out.mask)).toEqual(expected);
    expect(out.note).toContain('The file does not give its slice spacing; it was taken as 2 mm from the positions of its frames.');
  });

  it('sparse SEG on the open grid (every other slice drawn), Spacing Between Slices = series step: slices between stay empty', () => {
    const frames = [0, 2].map((k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));
    const out = readDicomSeg(segFile({ ...fourByFour, spacingBetweenSlices: 1, frames }), T4);
    expect([0, 1, 2, 3].map((k) => out.mask.slice(16 * k, 16 * k + 16).every((v) => v === 1))).toEqual([true, false, true, false]);
    expect(out.mask.slice(16, 32).every((v) => v === 0)).toBe(true);
  });

  it('sparse SEG on the open grid, no Spacing Between Slices: slices between stay empty, and it says so', () => {
    const frames = [0, 2].map((k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));
    const out = readDicomSeg(segFile({ ...fourByFour, frames }), T4);
    expect([0, 1, 2, 3].map((k) => out.mask[16 * k])).toEqual([1, 0, 1, 0]);
    expect(out.note).toContain(
      'The file does not give its slice spacing; its frames lie on slices of the open series, so the slices between them were read as empty.'
    );
  });

  it('on the open grid, no Spacing Between Slices, but Slice Thickness = the gap: read as a coarser stack', () => {
    const frames = [0, 2].map((k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));
    const out = readDicomSeg(segFile({ ...fourByFour, sliceThickness: 2, frames }), T4);
    // Two slices 2 mm apart at z 0 and 2: z 1 lies halfway (floor(0.5 + 0.5) = slice 1), z 3 halfway past the end (outside).
    expect([0, 1, 2, 3].map((k) => out.mask[16 * k])).toEqual([1, 1, 1, 0]);
    expect(out.note).toContain('it was taken as 2 mm from the positions of its frames');
  });

  it('Spacing Between Slices that does not match the frame positions is refused', () => {
    const frames = [0, 3].map((k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));
    expect(() => readDicomSeg(segFile({ ...fourByFour, spacingBetweenSlices: 2, frames }), T4)).toThrow(
      'The frame positions in this DICOM-SEG do not match its Spacing Between Slices, so it cannot be placed on the image. ' +
        'Export the segmentation again from the program that made it, or save it as NIfTI.'
    );
  });

  it('a negative Spacing Between Slices is read by its size, and zero as not given (as before)', () => {
    const neg = readDicomSeg(segFile({ ...coarse, spacingBetweenSlices: -2, frames: coarseFrames }), T4);
    expect(Array.from(neg.mask)).toEqual(expected);
    expect(neg.note ?? '').not.toMatch(/slice spacing|Spacing Between Slices/);
    const zero = readDicomSeg(segFile({ ...coarse, spacingBetweenSlices: 0, frames: coarseFrames }), T4);
    expect(Array.from(zero.mask)).toEqual(expected);
    expect(zero.note).toContain('it was taken as 2 mm from the positions of its frames');
  });

  it('a Spacing Between Slices rounded in the header (0.3 %, negative) gives way to the frames’ own step, and it says so', () => {
    // 11 frames 1 mm apart; 10 × 0.003 mm = 0.03 mm off at the far end, more than the 0.02 mm a frame may be off.
    const frames = Array.from({ length: 11 }, (_, k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));
    const out = readDicomSeg(segFile({ ...fourByFour, spacingBetweenSlices: -1.003, frames }), T4);
    expect(Array.from(out.mask)).toEqual(ones(64));
    // The open series holds 4 of the 11 slices; the other 7 are said to be left out (#192, S10).
    expect(out.note).toBe(
      'The file gives its Spacing Between Slices as 1.003 mm, but its frames lie 1 mm apart; 1 mm was used. ' +
        '112 segmented voxels of this DICOM-SEG lie outside the series open in the viewer and were left out; 7 of its slices lie wholly outside it.'
    );
    // 0.8 % off: refused.
    expect(() => readDicomSeg(segFile({ ...fourByFour, spacingBetweenSlices: 1.008, frames }), T4)).toThrow(/do not match its Spacing Between Slices/);
  });
});

describe('M5: the slice step from the frame positions', () => {
  it('a finer evenly spaced SEG (0.513 mm, 300 frames, no Spacing Between Slices) is read', () => {
    const frames = Array.from({ length: 300 }, (_, k) => ({
      segment: 1,
      // Positions as a writer prints them: rounded to 0.1 µm.
      position: [0, 0, Math.round(k * 0.5133333 * 1e4) / 1e4],
      pixels: [k % 2],
    }));
    const out = readDicomSeg(segFile({ type: 'BINARY', rows: 1, columns: 1, pixelSpacing: [1, 1], frames }));
    expect(out.dims).toEqual([1, 1, 300]);
    expect(Array.from(out.mask)).toEqual(frames.map((f) => f.pixels[0]));
    expect(out.spacing[2]).toBeCloseTo(0.51333, 4);
    expect(out.note).toContain('it was taken as 0.513 mm from the positions of its frames');
  });

  it('frames whose gaps are not multiples of one step are refused as not evenly spaced', () => {
    const frames = [0, 2, 5].map((z) => ({ segment: 1, position: [0, 0, z], pixels: [1] }));
    expect(() => readDicomSeg(segFile({ type: 'BINARY', rows: 1, columns: 1, pixelSpacing: [1, 1], frames }))).toThrow(
      'The slices of this DICOM-SEG are not evenly spaced, so it cannot be placed on the image. ' +
        'Export the segmentation again from the program that made it, or save it as NIfTI.'
    );
  });
});

describe('M3: no slice positions', () => {
  it('refused even with Dimension Index Values and an open series of the same size', () => {
    const frames = [0, 1, 2, 3].map((k) => ({ segment: 1, div: [1, 4 - k], pixels: ones(16) }));
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames }), T4)).toThrow(
      'This DICOM-SEG gives no slice positions, so it cannot be placed on the image. ' +
        'Export the segmentation again from the program that made it, or save it as NIfTI.'
    );
  });

  it('one shared position for every frame (none per frame) is refused, not stacked on one slice', () => {
    const frames = [0, 1].map(() => ({ segment: 1, pixels: ones(16) }));
    expect(() => readDicomSeg(segFile({ ...fourByFour, sharedPosition: [0, 0, 0], frames }), T4)).toThrow(
      'Two frames of segment 1 in this DICOM-SEG lie at the same position, so it cannot be placed on the image.'
    );
  });
});

describe('M4: overlapping segments', () => {
  const segments = [
    { number: 1, label: 'lesion' },
    { number: 2, label: 'liver' },
  ];
  const lesion = Array.from({ length: 16 }, (_, p) => (p === 5 || p === 6 ? 1 : 0));

  it('a segment that lies entirely inside another is refused', () => {
    const frames = [
      { segment: 1, position: at4(0), pixels: lesion },
      { segment: 2, position: at4(0), pixels: ones(16) },
    ];
    expect(() => readDicomSeg(segFile({ ...fourByFour, segments, frames }), T4)).toThrow(
      'Segment 1 (lesion) lies entirely inside segment 2 (liver) in this DICOM-SEG, and a reference holds one label per voxel; save the segments as separate files and score them one at a time.'
    );
  });

  it('a partial overlap keeps the higher segment number there, whatever the frame order, and says so', () => {
    const liver = Array.from({ length: 16 }, (_, p) => (p >= 6 ? 1 : 0));
    for (const order of [0, 1]) {
      const fr = [
        { segment: 1, position: at4(0), pixels: lesion },
        { segment: 2, position: at4(0), pixels: liver },
      ];
      const out = readDicomSeg(segFile({ ...fourByFour, segments, frames: order ? fr.reverse() : fr }), T4);
      expect(out.mask[5]).toBe(1);
      expect(out.mask[6]).toBe(2);
      expect(out.note).toContain('Segment 1 (lesion) overlaps segment 2 (liver) in 1 voxel; segment 2 is kept there.');
    }
  });
});

describe('H1 / M6: incomplete and oversized files are refused', () => {
  const frames = [0, 1, 2, 3].map((k) => ({ segment: 1, position: at4(k), pixels: Array.from({ length: 16 }, (_, p) => (p + k) % 3) }));

  it('uncompressed pixel data shorter than the frames need', () => {
    expect(() =>
      readDicomSeg(segFile({ ...fourByFour, type: 'LABELMAP', bits: 8, frames, rawPixel: new Uint8Array(16 * 3).buffer }), T4)
    ).toThrow(INCOMPLETE);
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames, rawPixel: new Uint8Array(6).buffer }), T4)).toThrow(INCOMPLETE);
  });

  it('a file cut short', () => {
    const full = segFile({ ...fourByFour, type: 'LABELMAP', bits: 8, frames });
    for (const frac of [0.99, 0.9, 0.5]) {
      expect(() => readDicomSeg(full.subarray(0, Math.floor(full.length * frac)), T4)).toThrow(
        /^(This DICOM-SEG file is incomplete \(its pixel data is cut short\); copy or export it again\.|This file could not be read as DICOM \(it may be cut short, or not be a DICOM file\); copy or export it again\.)$/
      );
    }
  });

  it('RLE: a segment cut short, a frame of only its header, offsets past the end, a wrong segment count', () => {
    const lm = { ...fourByFour, type: 'LABELMAP' as const, bits: 8 as const, rle: true, frames };
    const enc = frames.map((f) => rleFrame(f.pixels, 8));
    const ab = (x: Uint8Array) => x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength) as ArrayBuffer;
    expect(() => readDicomSeg(segFile({ ...lm, fragments: enc.map((e) => ab(e.slice(0, 66))) }), T4)).toThrow(INCOMPLETE);
    expect(() => readDicomSeg(segFile({ ...lm, fragments: enc.map((e) => ab(e.slice(0, 64))) }), T4)).toThrow(INCOMPLETE);
    const past = enc.map((e) => {
      const x = e.slice();
      new DataView(x.buffer).setUint32(4, 1e6, true);
      return ab(x);
    });
    expect(() => readDicomSeg(segFile({ ...lm, fragments: past }), T4)).toThrow(DAMAGED);
    const count = enc.map((e) => {
      const x = e.slice();
      new DataView(x.buffer).setUint32(0, 2, true);
      return ab(x);
    });
    expect(() => readDicomSeg(segFile({ ...lm, fragments: count }), T4)).toThrow(DAMAGED);
    expect(() => readDicomSeg(segFile({ ...lm, fragments: enc.slice(0, 3).map(ab) }), T4)).toThrow(INCOMPLETE);
  });

  it('a header claiming a huge image is refused at once, before anything is allocated', () => {
    const t0 = performance.now();
    expect(() =>
      readDicomSeg(segFile({ type: 'LABELMAP', bits: 8, rows: 30000, columns: 30000, frames: [{ position: [0, 0, 0], pixels: [] }], rawPixel: new Uint8Array(1024).buffer }), T4)
    ).toThrow(
      'This DICOM-SEG is too large to read here (more than 268 million voxels); save the segmentation on the grid of the series it was drawn on, or as NIfTI on that grid.'
    );
    expect(() =>
      readDicomSeg(segFile({ type: 'LABELMAP', bits: 8, rows: 1000, columns: 1000, frames: [{ position: [0, 0, 0], pixels: [] }], rawPixel: new Uint8Array(1024).buffer }), T4)
    ).toThrow(INCOMPLETE);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('LOW: plain refusals and checks', () => {
  const frames = [0, 1].map((k) => ({ segment: 1, position: at4(k), pixels: ones(16) }));

  it('big endian, deflate, 1-bit RLE, no frames', () => {
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames, transferSyntax: '1.2.840.10008.1.2.2' }), T4)).toThrow(
      'This DICOM-SEG is stored big-endian, which cannot be read here; save it as little endian.'
    );
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames, transferSyntax: '1.2.840.10008.1.2.1.99' }), T4)).toThrow(
      'This DICOM file is deflate-compressed, which cannot be read here; save it uncompressed or RLE-compressed.'
    );
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames, transferSyntax: RLE_LOSSLESS, fragments: [new ArrayBuffer(70), new ArrayBuffer(70)] }), T4)).toThrow(
      'This DICOM-SEG stores 1-bit pixels RLE-compressed, which cannot be read here; save it uncompressed.'
    );
    expect(() => readDicomSeg(segFile({ ...fourByFour, frames: [], rawPixel: new ArrayBuffer(2) }), T4)).toThrow('This DICOM-SEG has no frames.');
  });

  it('frames with different pixel spacings, or different Spacing Between Slices, are refused', () => {
    expect(() =>
      readDicomSeg(segFile({ ...fourByFour, frames: [{ ...frames[0]!, pixelSpacing: [1, 1] }, { ...frames[1]!, pixelSpacing: [2, 2] }] }), T4)
    ).toThrow('The frames of this DICOM-SEG have different pixel spacings, so it cannot be placed on the image.');
    expect(() =>
      readDicomSeg(
        segFile({
          ...fourByFour,
          frames: [
            { ...frames[0]!, pixelSpacing: [1, 1], spacingBetweenSlices: 1 },
            { ...frames[1]!, pixelSpacing: [1, 1], spacingBetweenSlices: 2 },
          ],
        }),
        T4
      )
    ).toThrow('The frames of this DICOM-SEG give different Spacing Between Slices, so it cannot be placed on the image.');
  });

  it('an in-plane shift under half a pixel keeps every voxel; over half a pixel moves it by one', () => {
    const px = Array.from({ length: 16 }, (_, p) => (p === 5 ? 1 : 0)); // (i 1, j 1)
    const shifted = (dx: number) =>
      readDicomSeg(segFile({ ...fourByFour, spacingBetweenSlices: 1, frames: [{ segment: 1, position: [dx, 0, 0], pixels: px }] }), T4).mask;
    expect(shifted(0.3)[5]).toBe(1);
    expect(shifted(-0.3)[5]).toBe(1);
    expect(shifted(0.7)[6]).toBe(1);
    expect(shifted(0.7)[5]).toBe(0);
    expect(shifted(-0.7)[4]).toBe(1);
  });

  it('says so when neither the series nor the frame of reference could be checked', () => {
    const open = { seriesInstanceUID: '2.25.5', frameOfReferenceUID: '2.25.6' };
    const UNCHECKED = 'This file does not say which series it belongs to; it was placed by its positions. Check it is for this study.';
    const noRefs = segFile({ ...fourByFour, frames, referencedSeries: null, frameOfReference: '' });
    expect(readDicomSeg(noRefs, T4, open).note).toContain(UNCHECKED);
    const forOnly = segFile({ ...fourByFour, frames, referencedSeries: null });
    expect(readDicomSeg(forOnly, T4, open).note ?? '').not.toContain(UNCHECKED);
    expect(readDicomSeg(forOnly, T4, { seriesInstanceUID: '2.25.5' }).note).toContain(UNCHECKED);
    expect(readDicomSeg(segFile({ ...fourByFour, frames }), T4, { seriesInstanceUID: '2.25.5' }).note ?? '').not.toContain(UNCHECKED);
  });
});
