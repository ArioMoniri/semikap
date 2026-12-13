import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti } from '../src/lib/ohif/volume-readers';
import {
  formatMl,
  gridOnSource,
  labelStats,
  labelStatsChunked,
  labelTableTsv,
  measuredGrid,
  mlDecimals,
  originWord,
  sliceGapText,
  sliceRangeText,
  voxelVolumeMm3,
  type LabelGrid,
} from '../src/lib/export/stats';
import { geometryFromImagePlanes, sliceSpacingWarning, type ImagePlane, type Vec3 } from '../src/lib/ohif/geometry';

/*
 * Made-up data on purpose: these tests need hand-computed ground truth, so the
 * label maps are tiny arrays written out here. The real head and neck CT
 * (examples/CT_AVM.nii.gz) is used where a real grid matters (gridOnSource)
 * and in e2e/label-volumes.spec.ts.
 */

/** A label map of `dims` with the given voxels set: [x, y, z, value]. */
function mask(dims: Vec3, voxels: Array<[number, number, number, number]>, wide = false): Uint8Array | Uint16Array {
  const out = wide ? new Uint16Array(dims[0] * dims[1] * dims[2]) : new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (const [x, y, z, v] of voxels) out[z * dims[0] * dims[1] + y * dims[0] + x] = v;
  return out;
}

const grid = (dims: Vec3, spacing: Vec3 | null, direction?: number[]): LabelGrid => ({ dims, spacing, ...(direction ? { direction } : {}) });

describe('labelStats', () => {
  it('counts every non-zero label with its volume, named from the segments', () => {
    // 8 voxels in a row on one slice: 0.5 × 0.5 × 2 mm = 0.5 mm³ = 0.0005 mL each.
    const labels = Uint8Array.from([0, 1, 1, 2, 0, 1, 3, 0]);
    const stats = labelStats(labels, grid([8, 1, 1], [0.5, 0.5, 2]), [
      { index: 1, label: 'Vessel' },
      { index: 2, label: 'Tumour' },
    ]);
    expect(stats).toEqual([
      { index: 1, label: 'Vessel', voxels: 3, ml: 0.0015, firstSlice: 0, lastSlice: 0, sliceCount: 1 },
      { index: 2, label: 'Tumour', voxels: 1, ml: 0.0005, firstSlice: 0, lastSlice: 0, sliceCount: 1 },
      { index: 3, label: 'Label 3', voxels: 1, ml: 0.0005, firstSlice: 0, lastSlice: 0, sliceCount: 1 },
    ]);
  });

  it('lists named segments that were erased with zero voxels', () => {
    expect(labelStats(new Uint16Array(4), grid([2, 2, 1], [1, 1, 1]), [{ index: 1, label: 'Vessel' }])).toEqual([
      { index: 1, label: 'Vessel', voxels: 0, ml: 0, firstSlice: null, lastSlice: null, sliceCount: 0 },
    ]);
  });

  it('one label: first slice, last slice and slice count along the slice axis', () => {
    // 4 × 3 × 5 voxels; the label is on slices 1, 2 and 3 (3 + 2 + 1 voxels).
    const dims: Vec3 = [4, 3, 5];
    const labels = mask(dims, [
      [0, 0, 1, 1],
      [1, 0, 1, 1],
      [3, 2, 1, 1],
      [2, 1, 2, 1],
      [2, 2, 2, 1],
      [0, 0, 3, 1],
    ]);
    // 6 voxels × 0.5 mm³ = 3 mm³ = 0.003 mL.
    expect(labelStats(labels, grid(dims, [0.5, 0.5, 2]), [{ index: 1, label: 'Lesion' }])).toEqual([
      { index: 1, label: 'Lesion', voxels: 6, ml: 0.003, firstSlice: 1, lastSlice: 3, sliceCount: 3 },
    ]);
  });

  it('two labels: each has its own range, and a gap lowers the slice count, not the range', () => {
    const dims: Vec3 = [4, 3, 5];
    const labels = mask(dims, [
      [0, 0, 0, 1],
      [1, 1, 1, 1],
      [3, 2, 2, 2],
      [0, 0, 4, 2],
      [1, 0, 4, 2],
    ]);
    // 1 × 1 × 1 mm voxels: 1 mm³ = 0.001 mL each.
    expect(
      labelStats(labels, grid(dims, [1, 1, 1]), [
        { index: 1, label: 'Liver' },
        { index: 2, label: 'Spleen' },
      ])
    ).toEqual([
      { index: 1, label: 'Liver', voxels: 2, ml: 0.002, firstSlice: 0, lastSlice: 1, sliceCount: 2 },
      { index: 2, label: 'Spleen', voxels: 3, ml: 0.003, firstSlice: 2, lastSlice: 4, sliceCount: 2 },
    ]);
  });

  it('an empty mask: no rows without segments, empty rows with them', () => {
    const dims: Vec3 = [4, 3, 5];
    expect(labelStats(new Uint8Array(60), grid(dims, [1, 1, 1]), [])).toEqual([]);
    expect(labelStats(new Uint8Array(60), grid(dims, [1, 1, 1]), [{ index: 2, label: 'Spleen' }])).toEqual([
      { index: 2, label: 'Spleen', voxels: 0, ml: 0, firstSlice: null, lastSlice: null, sliceCount: 0 },
    ]);
  });

  it('follows the grid slice axis: a sagittal series counts its own slices, not z', () => {
    // A sagittal stack: i runs along patient y, j along −z, slices (k) along x.
    const dims: Vec3 = [3, 2, 6];
    const sagittal = [0, 1, 0, 0, 0, -1, 1, 0, 0];
    // One row at the same patient z (j = 0) on slices 2 to 4: read along z it would be one slice.
    const labels = mask(dims, [
      [0, 0, 2, 1],
      [1, 0, 3, 1],
      [2, 0, 4, 1],
    ]);
    expect(labelStats(labels, grid(dims, [0.9, 0.9, 4], sagittal), [])).toEqual([
      // 3 voxels × 0.9 × 0.9 × 4 mm = 9.72 mm³.
      { index: 1, label: 'Label 1', voxels: 3, ml: 0.00972, firstSlice: 2, lastSlice: 4, sliceCount: 3 },
    ]);
  });

  it('reads 16-bit label maps, with values above 255', () => {
    const dims: Vec3 = [2, 2, 3];
    const labels = mask(dims, [[0, 0, 0, 300], [1, 1, 2, 300], [0, 1, 1, 7]], true);
    expect(labelStats(labels, grid(dims, [2, 2, 2]), [])).toEqual([
      { index: 7, label: 'Label 7', voxels: 1, ml: 0.008, firstSlice: 1, lastSlice: 1, sliceCount: 1 },
      { index: 300, label: 'Label 300', voxels: 2, ml: 0.016, firstSlice: 0, lastSlice: 2, sliceCount: 2 },
    ]);
  });

  it('counts the same on a view into a larger buffer (unaligned start, odd slice size)', () => {
    // 5 × 3 voxels per slice (15, not a multiple of 4), starting 3 bytes into the buffer.
    const dims: Vec3 = [5, 3, 4];
    const plain = mask(dims, [[4, 2, 0, 1], [0, 0, 1, 2], [3, 1, 1, 1], [4, 2, 3, 2], [0, 0, 3, 1]]) as Uint8Array;
    const buffer = new Uint8Array(plain.length + 8).fill(9);
    buffer.set(plain, 3);
    const view = new Uint8Array(buffer.buffer, 3, plain.length);
    const g = grid(dims, [1, 1, 1]);
    expect(labelStats(view, g, [])).toEqual(labelStats(Array.from(plain), g, []));
    expect(labelStats(view, g, [])).toEqual([
      { index: 1, label: 'Label 1', voxels: 3, ml: 0.003, firstSlice: 0, lastSlice: 3, sliceCount: 3 },
      { index: 2, label: 'Label 2', voxels: 2, ml: 0.002, firstSlice: 1, lastSlice: 3, sliceCount: 2 },
    ]);
  });

  it('names a segment with a blank name after its value', () => {
    const stats = labelStats(Uint8Array.from([1, 2]), grid([2, 1, 1], [1, 1, 1]), [
      { index: 1, label: '' },
      { index: 2, label: '  ' },
    ]);
    expect(stats.map((s) => s.label)).toEqual(['Label 1', 'Label 2']);
  });

  it('has no volume when the spacing is not known', () => {
    const [row] = labelStats(Uint8Array.from([1, 1, 0, 0]), grid([2, 2, 1], null), []);
    expect(row).toEqual({ index: 1, label: 'Label 1', voxels: 2, ml: null, firstSlice: 0, lastSlice: 0, sliceCount: 1 });
  });

  it('rejects a label map that does not match its grid', () => {
    expect(() => labelStats(new Uint8Array(7), grid([2, 2, 2], [1, 1, 1]), [])).toThrow(/does not match/);
  });
});

describe('voxelVolumeMm3', () => {
  it('is the product of the spacings on a straight grid, anisotropic or not', () => {
    expect(voxelVolumeMm3(grid([1, 1, 1], [1, 1, 1]))).toBe(1);
    // 0.7 × 0.7 × 5 mm (thick axial slices) = 2.45 mm³.
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.7, 0.7, 5]))).toBeCloseTo(2.45, 12);
    // 0.5 × 0.25 × 3 mm, identity direction = 0.375 mm³.
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.5, 0.25, 3], [1, 0, 0, 0, 1, 0, 0, 0, 1]))).toBeCloseTo(0.375, 12);
  });

  it('is unchanged by rotating the grid (oblique acquisition)', () => {
    // Rotated 30° about x: j = (0, cos 30°, sin 30°), k = (0, −sin 30°, cos 30°).
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    // 0.8 × 0.8 × 2.5 mm = 1.6 mm³, whatever the tilt.
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.8, 0.8, 2.5], [1, 0, 0, 0, c, s, 0, -s, c]))).toBeCloseTo(1.6, 12);
    // A double-oblique grid: rotate that again by 40° about z.
    const c2 = Math.cos((40 * Math.PI) / 180);
    const s2 = Math.sin((40 * Math.PI) / 180);
    const rot = (v: number[]) => [c2 * v[0]! - s2 * v[1]!, s2 * v[0]! + c2 * v[1]!, v[2]!];
    const dir = [...rot([1, 0, 0]), ...rot([0, c, s]), ...rot([0, -s, c])];
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.8, 0.8, 2.5], dir))).toBeCloseTo(1.6, 12);
  });

  it('is not thrown off by direction cosines rounded to six decimals, as DICOM files write them', () => {
    // cos 30° = 0.8660254… written as 0.866025: the vectors are 3.5e-7 short of unit length.
    const rounded = [1, 0, 0, 0, 0.866025, 0.5, 0, -0.5, 0.866025];
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.8, 0.8, 2.5], rounded))).toBeCloseTo(1.6, 12);
  });

  it('is unchanged by the slice order (feet-to-head or head-to-feet)', () => {
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.5, 0.5, 2], [1, 0, 0, 0, 1, 0, 0, 0, -1]))).toBeCloseTo(0.5, 12);
  });

  it('uses the distance between slice planes when the stack is sheared (gantry tilt)', () => {
    // 1 × 1 mm pixels in axial planes; each slice sits 3 mm further along a
    // line tilted 20° from the slice normal. The planes are 3 × cos 20° =
    // 2.819077862 mm apart, so a voxel holds 2.819077862 mm³, not 3.
    const tilt = (20 * Math.PI) / 180;
    const k = [0, Math.sin(tilt), Math.cos(tilt)];
    expect(voxelVolumeMm3(grid([1, 1, 1], [1, 1, 3], [1, 0, 0, 0, 1, 0, ...k]))).toBeCloseTo(2.819077862, 9);
  });

  it('matches the geometry the viewer bridge builds from a tilted DICOM stack', () => {
    const tilt = (20 * Math.PI) / 180;
    const planes: ImagePlane[] = Array.from({ length: 10 }, (_, n) => ({
      imagePositionPatient: [-100, -100 + 3 * n * Math.sin(tilt), 50 + 3 * n * Math.cos(tilt)],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      rowPixelSpacing: 0.6,
      columnPixelSpacing: 0.6,
      rows: 8,
      columns: 8,
    }));
    const g = geometryFromImagePlanes(planes);
    expect(g.spacing[2]).toBeCloseTo(3, 9);
    // 0.6 × 0.6 × 2.819077862 = 1.01486803 mm³.
    expect(voxelVolumeMm3(g)).toBeCloseTo(1.01486803, 8);
    // 250 voxels = 253.7170076 mm³ = 0.2537170076 mL.
    const labels = new Uint8Array(8 * 8 * 10);
    labels.fill(1, 64, 64 + 250);
    expect(labelStats(labels, g, [])[0]!.ml).toBeCloseTo(0.2537170076, 9);
  });

  it('is null when the spacing is missing, zero, negative or not a number, or the axes are flat', () => {
    expect(voxelVolumeMm3(grid([1, 1, 1], null))).toBeNull();
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.5, 0, 2]))).toBeNull();
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.5, -1, 2]))).toBeNull();
    expect(voxelVolumeMm3(grid([1, 1, 1], [0.5, Number.NaN, 2]))).toBeNull();
    expect(voxelVolumeMm3(grid([1, 1, 1], [Infinity, 1, 2]))).toBeNull();
    // k lies in the slice plane: no thickness.
    expect(voxelVolumeMm3(grid([1, 1, 1], [1, 1, 1], [1, 0, 0, 0, 1, 0, 1, 0, 0]))).toBeNull();
  });
});

describe('measuredGrid', () => {
  const geometry = { dims: [4, 4, 10] as Vec3, spacing: [0.5, 0.5, 2] as Vec3, origin: [0, 0, 0] as Vec3, direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

  it('keeps the spacing of an evenly spaced stack', () => {
    expect(measuredGrid(geometry, null)).toEqual({ dims: [4, 4, 10], spacing: [0.5, 0.5, 2], direction: geometry.direction });
  });

  it('drops the spacing when the slices are unevenly spaced', () => {
    expect(measuredGrid(geometry, 'Slice spacing in this series is not uniform').spacing).toBeNull();
  });

  it('drops the spacing of a single slice: the step to the next slice was never measured', () => {
    expect(measuredGrid({ ...geometry, dims: [4, 4, 1], spacing: [0.5, 0.5, 1] }, null).spacing).toBeNull();
  });

  it('has no volume for slices that all share one position (the 1 mm step is made up)', () => {
    // Two and six copies of a slice at one position, as the viewer's bridge sees them.
    for (const n of [2, 6]) {
      const planes: ImagePlane[] = Array.from({ length: n }, () => ({
        imagePositionPatient: [0, 0, 7] as Vec3,
        rowCosines: [1, 0, 0] as Vec3,
        columnCosines: [0, 1, 0] as Vec3,
        rowPixelSpacing: 0.5,
        columnPixelSpacing: 0.5,
        rows: 4,
        columns: 4,
      }));
      const g = geometryFromImagePlanes(planes);
      expect(g.spacing[2]).toBe(1);
      const shown = measuredGrid(g, sliceSpacingWarning(planes.map((p) => p.imagePositionPatient)));
      expect(shown.spacing, `${n} slices`).toBeNull();
      expect(labelStats(new Uint8Array(16 * n).fill(1), shown, [])[0]!.ml).toBeNull();
    }
  });
});

describe('gridOnSource', () => {
  // examples/CT_AVM.nii.gz: a diagonal affine with float32 steps.
  const sx = 0.719942569732666;
  const sy = 0.7209135890007019;
  const file = { dims: [256, 242, 154] as Vec3, affineRas: [[sx, 0, 0, -73.4], [0, sy, 0, -69.7], [0, 0, 1, -64.1], [0, 0, 0, 1]] };
  // What the viewer has for it: the converted DICOM series, six decimals, slices head to feet.
  const viewer = grid([256, 242, 154], [0.719943, 0.720914, 1], [-1, 0, 0, 0, -1, 0, 0, 0, -1]);

  it('takes the exact steps of the file, so the volume is the file affine determinant', () => {
    // The six-decimal grid is off by about one part in a million.
    expect(voxelVolumeMm3(viewer)).toBeCloseTo(0.519017, 6);
    const exact = gridOnSource(viewer, file);
    expect(exact.spacing).toEqual([sx, sy, 1]);
    expect(exact.direction).toEqual([-1, 0, 0, 0, -1, 0, 0, 0, -1]);
    // 0.719942569732666 × 0.7209135890007019 × 1 = 0.5190163818203644 mm³.
    expect(voxelVolumeMm3(exact)).toBe(0.5190163818203644);
    expect(exact.dims).toEqual(viewer.dims);
  });

  it('follows swapped axes: a file stored slice-first still gives each viewer axis its own step', () => {
    // File axes: i along patient z (3 mm), j along x (0.5 mm), k along y (0.8 mm).
    const swapped = { dims: [40, 100, 80] as Vec3, affineRas: [[0, 0.5, 0, 0], [0, 0, 0.8, 0], [3, 0, 0, 0], [0, 0, 0, 1]] };
    // Viewer: columns along LPS x (file j, flipped), rows along LPS y (file k, flipped), slices along z (file i).
    const shown = grid([100, 80, 40], [0.5, 0.8, 3], [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const exact = gridOnSource(shown, swapped);
    expect(exact.spacing).toEqual([0.5, 0.8, 3]);
    expect(exact.direction).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(voxelVolumeMm3(exact)).toBeCloseTo(1.2, 12);
  });

  it('through the real conversion: CT_AVM as the viewer shows it measures as the file does', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
    let n = 0;
    const planes: ImagePlane[] = volumeToDicomSeries(vol, { name: 'CT_AVM.nii.gz', uid: () => `2.25.${++n}`, date: '20260101' }).instances.map(({ metadata: m }) => ({
      imagePositionPatient: m.ImagePositionPatient as Vec3,
      rowCosines: (m.ImageOrientationPatient as number[]).slice(0, 3) as Vec3,
      columnCosines: (m.ImageOrientationPatient as number[]).slice(3, 6) as Vec3,
      rowPixelSpacing: (m.PixelSpacing as number[])[0]!,
      columnPixelSpacing: (m.PixelSpacing as number[])[1]!,
      rows: m.Rows as number,
      columns: m.Columns as number,
    }));
    const shown = measuredGrid(geometryFromImagePlanes(planes), null);
    expect(voxelVolumeMm3(shown)).not.toBe(0.5190163818203644);
    expect(voxelVolumeMm3(gridOnSource(shown, vol))).toBeCloseTo(0.5190163818203644, 15);
    // 4,000 voxels: 2.07606552728 mL.
    const labels = new Uint8Array(256 * 242 * 154);
    labels.fill(1, 1000, 5000);
    expect(labelStats(labels, gridOnSource(shown, vol), [])[0]!.ml).toBe(2.07606552728);
  }, 60_000);

  it('leaves the grid alone when the file is not the same lattice', () => {
    // Other voxel counts, another step, or a tilt the viewer grid does not have.
    expect(gridOnSource(viewer, { ...file, dims: [256, 242, 100] })).toBe(viewer);
    expect(gridOnSource(viewer, { ...file, affineRas: [[0.9, 0, 0, 0], [0, sy, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] })).toBe(viewer);
    const c = Math.cos(0.1);
    const s = Math.sin(0.1);
    expect(gridOnSource(viewer, { ...file, affineRas: [[sx, 0, 0, 0], [0, sy * c, -s, 0], [0, sy * s, c, 0], [0, 0, 0, 1]] })).toBe(viewer);
    expect(gridOnSource(viewer, null)).toBe(viewer);
  });

  it('does not invent a spacing the viewer grid does not have', () => {
    const unknown = { ...viewer, spacing: null };
    expect(gridOnSource(unknown, file)).toBe(unknown);
  });
});

describe('labelStatsChunked', () => {
  // 256 × 256 voxels per slice: the count looks at the clock after every slice.
  const dims: Vec3 = [256, 256, 40];
  const per = 256 * 256;
  const labels = new Uint8Array(per * 40);
  for (let k = 5; k < 30; k++) labels.fill(1 + (k % 3), k * per + 10, k * per + 20);
  const g = grid(dims, [0.7, 0.7, 1.5]);
  const segments = [{ index: 1, label: 'A' }];

  it('gives the same rows as the one-pass count', async () => {
    expect(await labelStatsChunked(labels, g, segments)).toEqual(labelStats(labels, g, segments));
  });

  it('hands control back whenever a chunk has used its time', async () => {
    // A clock that advances 5 ms per reading: every slice looks slow.
    let t = 0;
    let pauses = 0;
    const rows = await labelStatsChunked(labels, g, segments, {
      budgetMs: 8,
      now: () => (t += 5),
      pause: async () => {
        pauses++;
      },
    });
    expect(rows).toEqual(labelStats(labels, g, segments));
    expect(pauses).toBeGreaterThanOrEqual(10);
    expect(pauses).toBeLessThan(40);
  });

  it('does not pause when the whole count fits in one chunk', async () => {
    let pauses = 0;
    await labelStatsChunked(labels, g, segments, { budgetMs: 8, now: () => 0, pause: async () => void pauses++ });
    expect(pauses).toBe(0);
  });

  it('stops when it is cancelled', async () => {
    const stop = new AbortController();
    let t = 0;
    const run = labelStatsChunked(labels, g, segments, {
      budgetMs: 8,
      now: () => (t += 5),
      pause: async () => stop.abort(),
      signal: stop.signal,
    });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('the table text', () => {
  it('names the origin in plain words', () => {
    expect(originWord({ type: 'MANUAL' })).toBe('hand');
    expect(originWord({ type: 'AUTOMATIC', algorithm: { name: 'nnU-Net', version: '2' } })).toBe('tool');
    // A model's output that a person changed.
    expect(originWord({ type: 'SEMIAUTOMATIC', algorithm: { name: 'nnU-Net', version: '2' } })).toBe('tool, edited');
  });

  it('says "not recorded" for a label nobody recorded an origin for, never "hand"', () => {
    // The viewer's brush and its own tools, and a segmentation opened from a file (a model's DICOM-SEG too).
    expect(originWord(undefined)).toBe('not recorded');
  });

  it('says "assisted" for a tool a person steered, before and after hand edits (they are not tracked apart)', () => {
    const sam = { name: 'SAM', version: '2.1', type: 'SEMIAUTOMATIC' as const };
    expect(originWord({ type: 'SEMIAUTOMATIC', algorithm: sam })).toBe('assisted');
  });

  it('writes slices as the viewer numbers them, from 1', () => {
    const row = { index: 1, label: 'L', voxels: 9, ml: 1 };
    expect(sliceRangeText({ ...row, firstSlice: 40, lastSlice: 96, sliceCount: 57 })).toBe('41–97');
    expect(sliceRangeText({ ...row, firstSlice: 7, lastSlice: 7, sliceCount: 1 })).toBe('8');
    expect(sliceRangeText({ ...row, voxels: 0, firstSlice: null, lastSlice: null, sliceCount: 0 })).toBe('—');
  });

  it('formats millilitres to the digits that matter', () => {
    expect(formatMl(0)).toBe('0.00');
    expect(formatMl(0.07785)).toBe('0.078');
    expect(formatMl(2.0760655)).toBe('2.08');
    expect(formatMl(99.994)).toBe('99.99');
    expect(formatMl(1523.44)).toBe('1523.4');
  });

  it('never prints a label that has voxels as zero', () => {
    // 0.519 mm³ (one voxel of the example CT) is 0.000519 mL.
    expect(formatMl(0.000519)).toBe('0.001');
    expect(formatMl(0.0004)).toBe('<0.001');
    expect(formatMl(0.0000005)).toBe('<0.001');
    expect(formatMl(0.0004, 2)).toBe('<0.01');
  });

  it('lines a column of volumes up on the point, without digits that mean nothing', () => {
    // Decimals for the column: what the smallest volume needs, leaving at most six digits for the largest.
    expect(mlDecimals([2.0760655, 0.07785])).toBe(3);
    expect(mlDecimals([2.0760655, 45])).toBe(2);
    expect(mlDecimals([150, 1523.44])).toBe(1);
    expect(mlDecimals([2.0760655, 0.07785, 1523.44])).toBe(2);
    expect(mlDecimals([0.07785, 151234.5])).toBe(1);
    // Empty labels and unknown volumes do not decide it.
    expect(mlDecimals([0, null, 150])).toBe(1);
    expect(mlDecimals([])).toBe(2);
    // Each value keeps its own digits and is padded with figure spaces (as wide as a digit) to the column's.
    const F = '\u2007';
    expect([2.0760655, 0.07785, 1523.44, 0].map((v) => formatMl(v, 2))).toEqual(['2.08', '0.08', `1523.4${F}`, '0.00']);
    expect([2.0760655, 0.07785].map((v) => formatMl(v, 3))).toEqual([`2.08${F}`, '0.078']);
    // Same width for every cell, so right-aligned they line up on the point.
    const cells = [2.0760655, 0.07785, 45.5].map((v) => formatMl(v, 3));
    expect(cells.map((c) => c.length - c.indexOf('.'))).toEqual([4, 4, 4]);
    expect(formatMl(0.0004, 2)).toBe('<0.01');
  });

  it('gives the slice count when slices in between are empty, so the range does not read as every slice', () => {
    const row = { index: 1, label: 'L', voxels: 9, ml: 1 };
    const cell = (r: Parameters<typeof sliceGapText>[0]) => [sliceRangeText(r), sliceGapText(r)].filter(Boolean).join(' ');
    // On slices 1, 6 and 154 only.
    expect(cell({ ...row, firstSlice: 0, lastSlice: 153, sliceCount: 3 })).toBe('1–154 (3 slices)');
    expect(cell({ ...row, firstSlice: 0, lastSlice: 2, sliceCount: 2 })).toBe('1–3 (2 slices)');
    // No gap: the range says it all.
    expect(sliceGapText({ ...row, firstSlice: 40, lastSlice: 96, sliceCount: 57 })).toBe('');
    expect(sliceGapText({ ...row, firstSlice: 7, lastSlice: 7, sliceCount: 1 })).toBe('');
    expect(sliceGapText({ ...row, voxels: 0, firstSlice: null, lastSlice: null, sliceCount: 0 })).toBe('');
  });

  it('copies as tab-separated rows with a header, one row per label', () => {
    const tsv = labelTableTsv([
      { index: 1, label: 'Liver', voxels: 4000, ml: 2.0760655, firstSlice: 40, lastSlice: 49, sliceCount: 10, origin: 'hand' },
      { index: 2, label: 'Left\tkidney\n(lower)', voxels: 150, ml: 0.07785, firstSlice: 60, lastSlice: 63, sliceCount: 3, origin: 'tool, edited' },
      { index: 5, label: 'Erased', voxels: 0, ml: 0, firstSlice: null, lastSlice: null, sliceCount: 0, origin: 'tool' },
    ]);
    expect(tsv.split('\n')).toEqual([
      'Value\tLabel\tVoxels\tVolume (mL)\tFirst slice\tLast slice\tSlices\tOrigin',
      '1\tLiver\t4000\t2.0761\t41\t50\t10\thand',
      '2\tLeft kidney (lower)\t150\t0.0779\t61\t64\t3\ttool, edited',
      '5\tErased\t0\t0\t\t\t0\ttool',
    ]);
  });

  it('leaves the volume cell empty when the spacing is not known', () => {
    const tsv = labelTableTsv([{ index: 1, label: 'Liver', voxels: 12, ml: null, firstSlice: 0, lastSlice: 0, sliceCount: 1, origin: 'hand' }]);
    expect(tsv.split('\n')[1]).toBe('1\tLiver\t12\t\t1\t1\t1\thand');
  });

  it('does not let a label name start a spreadsheet formula', () => {
    const tsv = labelTableTsv([{ index: 1, label: '=SUM(A1)', voxels: 1, ml: 0.001, firstSlice: 0, lastSlice: 0, sliceCount: 1, origin: 'hand' }]);
    expect(tsv.split('\n')[1]!.split('\t')[1]).toBe("'=SUM(A1)");
  });
});
