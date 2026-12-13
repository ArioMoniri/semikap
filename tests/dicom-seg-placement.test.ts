import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { segFile, type SegFrameSpec } from './fixtures/dicom-seg-file';

/**
 * Slice S10 of #192: a DICOM-SEG reference in Evaluate is placed by the
 * geometry of its frames (each Image Position projected on the slice normal
 * and matched to the slices of the open series), never by frame order or by
 * Dimension Index Values. Ported from the released line's seg-to-grid tests
 * (v0.16.x: sparse frames, label priority on overlap, out-of-grid guard) onto
 * the real chest CT in examples/ (Lung-PET-CT-Dx, 256 × 196 × 41, 5 mm
 * slices), opened head first (descending z) so that no ordering accident can
 * make a wrong placement come out right. The SEGs are written with dcmjs from
 * that CT's own geometry; the region is the voxels over 150 HU in one octant.
 */

type V3 = [number, number, number];
interface Grid {
  dims: V3;
  spacing: V3;
  origin: V3;
  r: V3;
  c: V3;
  n: V3;
}
const toVG = (g: Grid): VolumeGeometry => ({ dims: g.dims, spacing: g.spacing, origin: g.origin, direction: [...g.r, ...g.c, ...g.n] });
const centre = (g: Grid, i: number, j: number, k: number): V3 =>
  [0, 1, 2].map((a) => g.origin[a]! + i * g.spacing[0] * g.r[a]! + j * g.spacing[1] * g.c[a]! + k * g.spacing[2] * g.n[a]!) as V3;

/** The CT's own grid (LPS, from the NIfTI sform) and the region on it. */
function load(path: string): { grid: Grid; truth: Uint8Array } {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)] as V3;
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  const col = (c: number): V3 => [-srow[0]![c]!, -srow[1]![c]!, srow[2]![c]!];
  const len = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  const unit = (a: number[]): V3 => [a[0]! / len(a), a[1]! / len(a), a[2]! / len(a)];
  const grid: Grid = { dims, spacing: [len(col(0)), len(col(1)), len(col(2))], origin: col(3), r: unit(col(0)), c: unit(col(1)), n: unit(col(2)) };
  const [nx, ny, nz] = dims;
  const truth = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const o = i + nx * (j + ny * k);
        const x = (datatype === 2 ? v.getUint8(off + o) : v.getInt16(off + 2 * o, true)) * slope + inter;
        if (x > 150 && i < nx * 0.6 && j < ny * 0.6 && k > nz * 0.35) truth[o] = 1;
      }
  return { grid, truth };
}

const { grid: T, truth } = load('examples/real/chest_ct.nii.gz');
const [nx, ny, nz] = T.dims;
const plane = nx * ny;
/** The same CT opened head first: slice 0 is the CT's last slice, the slice normal points the other way. */
const D: Grid = { ...T, origin: centre(T, 0, 0, nz - 1), n: [-T.n[0], -T.n[1], -T.n[2]] };
const open = toVG(D);
/** A mask on T, re-indexed onto D. */
const onD = (m: Uint8Array): Uint8Array => {
  const out = new Uint8Array(m.length);
  for (let k = 0; k < nz; k++) out.set(m.subarray(k * plane, (k + 1) * plane), (nz - 1 - k) * plane);
  return out;
};
const sliceOf = (m: ArrayLike<number>, k: number) => Array.from((m as Uint8Array).subarray(k * plane, (k + 1) * plane));
const has = (m: Uint8Array, k: number) => m.subarray(k * plane, (k + 1) * plane).some(Boolean);
/** Slices of T drawn in the SEG: every third slice that holds part of the region (gaps between frames). */
const drawn = Array.from({ length: nz }, (_, k) => k).filter((k) => k % 3 === 0 && has(truth, k));
/** A fixed shuffle of the frames, so neither frame order nor its reverse is the slice order. */
const shuffle = <X>(xs: X[]): X[] => xs.map((x, i) => ({ x, key: (i * 7919) % 104729 })).sort((a, b) => (a.key % 13) - (b.key % 13) || a.key - b.key).map((e) => e.x);

const seg = (frames: SegFrameSpec[], extra: Partial<Parameters<typeof segFile>[0]> = {}) =>
  segFile({
    type: 'BINARY',
    rows: ny,
    columns: nx,
    pixelSpacing: [T.spacing[1], T.spacing[0]],
    sharedOrientation: [...T.r, ...T.c],
    segments: [
      { number: 1, label: 'bone' },
      { number: 2, label: 'vessel' },
    ],
    frames,
    ...extra,
  });

/** The region on T with only the drawn slices kept. */
const sparse = (m: Uint8Array, keep: number[]) => {
  const out = new Uint8Array(m.length);
  for (const k of keep) out.set(m.subarray(k * plane, (k + 1) * plane), k * plane);
  return out;
};
const differing = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let d = 0;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) d++;
  return d;
};
/** What a reader that stacks frames by Dimension Index Values (here: frame order) would make of `frames`. */
const byIndex = (frames: SegFrameSpec[]) => {
  const out = new Uint8Array(nx * ny * nz);
  frames.forEach((f, i) => out.set(Array.from(f.pixels), i * plane));
  return out;
};

const NONE_ON =
  'None of the segmented voxels of this DICOM-SEG falls on a voxel of the series open in the viewer (it lies outside the series, or its segments are smaller than the series\u2019 voxels), so it cannot be used as its reference. Check that it was made for this series.';

describe('DICOM-SEG in Evaluate: frames placed by geometry on a real CT opened head first (S10)', () => {
  it('sparse frames, shuffled, Dimension Index Values in frame order: each frame lands on its own slice', () => {
    const frames = shuffle(drawn.map((k) => ({ segment: 1, position: centre(T, 0, 0, k), pixels: sliceOf(truth, k) })));
    frames.forEach((f, i) => Object.assign(f, { div: [1, i + 1] }));
    const want = onD(sparse(truth, drawn));
    expect(drawn.length).toBeGreaterThan(4);
    expect(want.reduce((s, v) => s + v, 0)).toBeGreaterThan(500);
    // The case tells the two readings apart: by index, almost every voxel would be wrong.
    expect(differing(byIndex(frames), want)).toBeGreaterThan(500);

    const noSpacing = readDicomSeg(seg(frames), open);
    expect(noSpacing.dims).toEqual([nx, ny, nz]);
    expect(differing(noSpacing.mask, want)).toBe(0);
    expect(noSpacing.note).toMatch(/slices between them were read as empty/);

    const withSpacing = readDicomSeg(seg(frames, { spacingBetweenSlices: T.spacing[2] }), open);
    expect(differing(withSpacing.mask, want)).toBe(0);
    expect(withSpacing.note).toBeUndefined();
  });

  it('two segments, frames interleaved: the higher segment is kept where they overlap, and it says so', () => {
    // Segment 2: the part of the region in the left third of the columns, so it overlaps segment 1 there.
    const two = new Uint8Array(truth.length);
    for (let o = 0; o < truth.length; o++) if (truth[o] && o % nx < nx * 0.3) two[o] = 1;
    const frames = shuffle([
      ...drawn.map((k) => ({ segment: 1, position: centre(T, 0, 0, k), pixels: sliceOf(truth, k) })),
      ...drawn.filter((k) => has(two, k)).map((k) => ({ segment: 2, position: centre(T, 0, 0, k), pixels: sliceOf(two, k) })),
    ]);
    const want = onD(sparse(truth, drawn));
    const two_ = onD(sparse(two, drawn));
    for (let o = 0; o < want.length; o++) if (two_[o]) want[o] = 2;
    expect(two_.reduce((s, v) => s + v, 0)).toBeGreaterThan(100);
    const out = readDicomSeg(seg(frames, { spacingBetweenSlices: T.spacing[2] }), open);
    expect(differing(out.mask, want)).toBe(0);
    expect(out.segmentNames).toEqual({ 1: 'bone', 2: 'vessel' });
    // Segment numbers only: the note names no label text from the file.
    expect(out.note).not.toMatch(/bone|vessel/);
    expect(out.note).toMatch(/^Segment 1 overlaps segment 2 in [\d,]+ voxels; segment 2 is kept there\.$/);
  });

  it('a frame without a position: refused with one sentence that names nothing from the file', () => {
    const frames: SegFrameSpec[] = drawn.map((k) => ({ segment: 1, position: centre(T, 0, 0, k), pixels: sliceOf(truth, k) }));
    delete frames[1]!.position;
    let message = '';
    try {
      readDicomSeg(seg(frames, { referencedSeries: '2.25.555', frameOfReference: '2.25.777' }), open, { seriesInstanceUID: '2.25.555' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe(
      'This DICOM-SEG gives no slice positions, so it cannot be placed on the image. Export the segmentation again from the program that made it, or save it as NIfTI.'
    );
    expect(message).not.toMatch(/2\.25\.|bone|vessel/);
  });

  it('frames that match no slice of the open series: refused when none lies inside it', () => {
    // The same frames moved 10 slices past the end of the series (out-of-grid guard of the released line).
    const frames = drawn.map((k) => ({ segment: 1, position: centre(T, 0, 0, k + nz + 10), pixels: sliceOf(truth, k) }));
    let message = '';
    try {
      readDicomSeg(seg(frames, { spacingBetweenSlices: T.spacing[2], referencedSeries: '2.25.555' }), open, { seriesInstanceUID: '2.25.555' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe(
      NONE_ON
    );
    expect(message).not.toMatch(/2\.25\.|bone/);
  });

  it('frames that match no slice of the open series: the part outside is left out, and the load message says how much', () => {
    // The drawn frames, and four more past the far end of the series that hold the last drawn slice again.
    const last = drawn[drawn.length - 1]!;
    const beyond = [nz, nz + 1, nz + 2, nz + 3];
    const frames = shuffle([
      ...drawn.map((k) => ({ segment: 1, position: centre(T, 0, 0, k), pixels: sliceOf(truth, k) })),
      ...beyond.map((k) => ({ segment: 1, position: centre(T, 0, 0, k), pixels: sliceOf(truth, last) })),
    ]);
    const lost = 4 * sliceOf(truth, last).filter(Boolean).length;
    const out = readDicomSeg(seg(frames, { spacingBetweenSlices: T.spacing[2] }), open);
    expect(differing(out.mask, onD(sparse(truth, drawn)))).toBe(0);
    expect(out.note).toBe(
      `${lost.toLocaleString('en')} segmented voxels of this DICOM-SEG lie outside the series open in the viewer and were left out; 4 of its slices lie wholly outside it.`
    );
  });
});

/**
 * Review of PR #201: what is left out is counted the way the resampling
 * reads the SEG (each voxel of the open series takes its nearest SEG voxel),
 * so the note and the refusal agree with the reference that is scored.
 * A 4 × 4 × 4 series of 1 mm voxels; hand-computed truth.
 */
describe('DICOM-SEG in Evaluate: left out and refused as the resampling reads it (review of #201)', () => {
  const S: VolumeGeometry = { dims: [4, 4, 4], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const ones = (n: number) => Array.from({ length: n }, () => 1);
  const zeros = (n: number) => Array.from({ length: n }, () => 0);
  const small = (frames: SegFrameSpec[], o: { rows?: number; columns?: number; pixelSpacing?: number[]; spacingBetweenSlices?: number; segments?: Array<{ number: number; label: string }> } = {}) =>
    segFile({
      type: 'BINARY',
      rows: o.rows ?? 4,
      columns: o.columns ?? 4,
      pixelSpacing: o.pixelSpacing ?? [1, 1],
      sharedOrientation: [1, 0, 0, 0, 1, 0],
      spacingBetweenSlices: o.spacingBetweenSlices ?? 1,
      ...(o.segments ? { segments: o.segments } : {}),
      frames,
    });
  const sum = (m: ArrayLike<number>) => Array.from(m).reduce((s, v) => s + (v ? 1 : 0), 0);
  const refusal = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };
  const left = (n: number, slices = 0) =>
    `${n} segmented voxels of this DICOM-SEG lie outside the series open in the viewer and were left out` +
    (slices ? `; ${slices} of its slices lie${slices === 1 ? 's' : ''} wholly outside it.` : '.');

  it('A: 3 mm slices, the first one\u2019s centre just outside but still read by slice 0: kept; only the far slice is left out', () => {
    const fr = [-1.4, 1.6, 4.6].map((z, k) => ({ segment: 1, position: [0, 0, z], pixels: k === 1 ? zeros(16) : ones(16) }));
    const out = readDicomSeg(small(fr, { spacingBetweenSlices: 3 }), S);
    expect(sum(out.mask)).toBe(16);
    expect(out.note).toBe(left(16, 1));
  });

  it('B: 4 mm pixels, the segmented column\u2019s centre outside the series but read by column 0: kept, nothing said', () => {
    const fr = [0, 1, 2, 3].map((z) => ({ segment: 1, position: [-1.5, 0, z], pixels: [1, 0, 1, 0] }));
    const out = readDicomSeg(small(fr, { rows: 2, columns: 2, pixelSpacing: [4, 4] }), S);
    expect(sum(out.mask)).toBe(16);
    expect(out.note).toBeUndefined();
  });

  it('C: slices half a slice off the series: every series voxel is filled, nothing is said to be left out', () => {
    const fr = [0.5, 1.5, 2.5, 3.5].map((z) => ({ segment: 1, position: [0, 0, z], pixels: ones(16) }));
    const out = readDicomSeg(small(fr), S);
    expect(sum(out.mask)).toBe(64);
    expect(out.note).toBeUndefined();
  });

  it('D: a finer SEG whose only voxel lies between the series\u2019 sampling points: refused, not an empty reference', () => {
    const pd = zeros(256);
    pd[1 + 16] = 1;
    const fr = [0, 1, 2, 3].map((z) => ({ segment: 1, position: [-0.375, -0.375, z], pixels: z === 0 ? pd : zeros(256) }));
    expect(refusal(() => readDicomSeg(small(fr, { rows: 16, columns: 16, pixelSpacing: [0.25, 0.25] }), S))).toBe(NONE_ON);
  });

  it('F, G: wholly outside in plane, or segmented only on a slice exactly half a slice before the series: refused', () => {
    const f = [0, 1, 2, 3].map((z) => ({ segment: 1, position: [10, 0, z], pixels: ones(16) }));
    expect(refusal(() => readDicomSeg(small(f), S))).toBe(NONE_ON);
    const g = [-0.5, 0.5, 1.5, 2.5, 3.5].map((z, k) => ({ segment: 1, position: [0, 0, z], pixels: k === 0 ? ones(16) : zeros(16) }));
    expect(refusal(() => readDicomSeg(small(g), S))).toBe(NONE_ON);
  });

  it('E: one segment inside and one wholly outside: refused by its number, not scored against nothing', () => {
    const fr = [
      { segment: 1, position: [0, 0, 0], pixels: ones(16) },
      { segment: 2, position: [0, 0, 9], pixels: ones(16) },
    ];
    const msg = refusal(() =>
      readDicomSeg(small(fr, { segments: [{ number: 1, label: 'alpha' }, { number: 2, label: 'beta' }] }), S)
    );
    expect(msg).toBe(
      'Segment 2 of this DICOM-SEG falls on no voxel of the series open in the viewer, so it would be scored against nothing. Remove it from the file, or open the series it was made for.'
    );
    expect(msg).not.toMatch(/alpha|beta/);
  });

  it('shifted in plane by two columns or rows, either way: half of every slice is left out, no slice wholly', () => {
    for (const shift of [
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
    ]) {
      const fr = [0, 1, 2, 3].map((z) => ({ segment: 1, position: [shift[0]!, shift[1]!, z], pixels: ones(16) }));
      const out = readDicomSeg(small(fr), S);
      expect(sum(out.mask), `shift ${shift}`).toBe(32);
      expect(out.note, `shift ${shift}`).toBe(left(32));
    }
  });

  it('a finer stack across the series: voxels between its sampling points are not said to be left out', () => {
    // 20 slices 0.2 mm apart from z = -0.45 to 3.35, all inside the series' extent (-0.5 to 3.5).
    const fr = Array.from({ length: 20 }, (_, k) => ({ segment: 1, position: [0, 0, -0.45 + 0.2 * k], pixels: ones(16) }));
    const out = readDicomSeg(small(fr, { spacingBetweenSlices: 0.2 }), S);
    expect(sum(out.mask)).toBe(64);
    expect(out.note).toBeUndefined();
  });
});
