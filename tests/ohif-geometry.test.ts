import { describe, expect, it } from 'vitest';
import {
  sliceSpacingWarning,
  affineRasToLps,
  geometryFromImagePlanes,
  quaternionAffine,
  sliceGeometry,
  voxelToWorld,
  type Affine,
} from '../src/lib/ohif/geometry';

const close = (a: number[], b: number[], eps = 1e-5) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(eps));
};

describe('affineRasToLps', () => {
  it('negates the first two world rows', () => {
    const ras: Affine = [
      [1, 0, 0, 10],
      [0, 2, 0, 20],
      [0, 0, 3, 30],
      [0, 0, 0, 1],
    ];
    close(affineRasToLps(ras).flat(), [-1, 0, 0, -10, 0, -2, 0, -20, 0, 0, 3, 30, 0, 0, 0, 1]);
  });
});

describe('sliceGeometry', () => {
  it('axis-aligned LPS volume: identity cosines, spacing and per-slice positions', () => {
    const lps: Affine = [
      [0.5, 0, 0, -100],
      [0, 0.75, 0, -120],
      [0, 0, 2.5, 40],
      [0, 0, 0, 1],
    ];
    const g = sliceGeometry(lps, 3);
    close(g.rowCosines, [1, 0, 0]);
    close(g.columnCosines, [0, 1, 0]);
    // DICOM PixelSpacing = [between rows (j), between columns (i)].
    close(g.pixelSpacing, [0.75, 0.5]);
    expect(g.sliceThickness).toBeCloseTo(2.5);
    close(g.positions[0]!, [-100, -120, 40]);
    close(g.positions[2]!, [-100, -120, 45]);
  });

  it('RAS-stored NIfTI (typical canonical): rows run toward patient left after RAS→LPS', () => {
    // Canonical RAS: +i points to patient Right, which is -x in LPS.
    const ras: Affine = [
      [1, 0, 0, -90],
      [0, 1, 0, -126],
      [0, 0, 1, -72],
      [0, 0, 0, 1],
    ];
    const g = sliceGeometry(affineRasToLps(ras), 2);
    close(g.rowCosines, [-1, 0, 0]);
    close(g.columnCosines, [0, -1, 0]);
    close(g.positions[0]!, [90, 126, -72]);
    close(g.positions[1]!, [90, 126, -71]);
  });

  it('flipped slice axis: positions walk downward, thickness stays positive', () => {
    const lps: Affine = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, -3, 50],
      [0, 0, 0, 1],
    ];
    const g = sliceGeometry(lps, 3);
    expect(g.sliceThickness).toBeCloseTo(3);
    close(g.positions[2]!, [0, 0, 44]);
  });

  it('oblique 30° rotation about z keeps unit cosines and orthogonality', () => {
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const lps: Affine = [
      [c * 0.8, -s * 0.9, 0, 5],
      [s * 0.8, c * 0.9, 0, 6],
      [0, 0, 1.2, 7],
      [0, 0, 0, 1],
    ];
    const g = sliceGeometry(lps, 2);
    close(g.rowCosines, [c, s, 0]);
    close(g.columnCosines, [-s, c, 0]);
    close(g.pixelSpacing, [0.9, 0.8]);
    close(g.positions[1]!, [5, 6, 8.2]);
  });
});

describe('quaternionAffine (NIfTI qform)', () => {
  it('identity quaternion with qfac=-1 flips k', () => {
    const a = quaternionAffine({ b: 0, c: 0, d: 0, qfac: -1, pixdim: [2, 3, 4], offset: [1, 2, 3] });
    expect(a[0]).toEqual([2, 0, 0, 1]);
    expect(a[1]).toEqual([0, 3, 0, 2]);
    expect(a[2]).toEqual([0, 0, -4, 3]);
  });
  it('180° about z (b=c=0, d=1) flips i and j', () => {
    const a = quaternionAffine({ b: 0, c: 0, d: 1, qfac: 1, pixdim: [1, 1, 1], offset: [0, 0, 0] });
    close(a[0]!.slice(0, 3), [-1, 0, 0]);
    close(a[1]!.slice(0, 3), [0, -1, 0]);
    close(a[2]!.slice(0, 3), [0, 0, 1]);
  });
});

describe('voxelToWorld', () => {
  it('applies the affine', () => {
    const a: Affine = [
      [2, 0, 0, 1],
      [0, 3, 0, 2],
      [0, 0, 4, 3],
      [0, 0, 0, 1],
    ];
    expect(voxelToWorld(a, [1, 1, 1])).toEqual([3, 5, 7]);
  });
});

describe('geometryFromImagePlanes', () => {
  it('derives origin, direction and spacing from sorted DICOM image planes', () => {
    const planes = [0, 1, 2].map((k) => ({
      imagePositionPatient: [10, 20, 30 + 2 * k] as [number, number, number],
      rowCosines: [1, 0, 0] as [number, number, number],
      columnCosines: [0, 1, 0] as [number, number, number],
      rowPixelSpacing: 0.7,
      columnPixelSpacing: 0.6,
      rows: 4,
      columns: 5,
    }));
    const g = geometryFromImagePlanes(planes);
    expect(g.dims).toEqual([5, 4, 3]);
    close(g.spacing, [0.6, 0.7, 2]);
    close(g.origin, [10, 20, 30]);
    close(g.direction, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('uses the actual slice step (not the cross product) as the third axis', () => {
    const planes = [0, 1].map((k) => ({
      imagePositionPatient: [0, 0, -3 * k] as [number, number, number],
      rowCosines: [1, 0, 0] as [number, number, number],
      columnCosines: [0, 1, 0] as [number, number, number],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      rows: 2,
      columns: 2,
    }));
    const g = geometryFromImagePlanes(planes);
    close(g.spacing, [1, 1, 3]);
    close(g.direction.slice(6), [0, 0, -1]);
  });

  it('single slice falls back to the plane normal with spacing 1', () => {
    const g = geometryFromImagePlanes([
      {
        imagePositionPatient: [0, 0, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        rows: 2,
        columns: 2,
      },
    ]);
    close(g.direction.slice(6), [0, 0, 1]);
    expect(g.spacing[2]).toBe(1);
  });
});

describe('sliceSpacingWarning', () => {
  const stack = (zs: number[]) => zs.map((z) => [10, -20, z]);
  it('is null for evenly spaced slices (within rounding) and short stacks', () => {
    expect(sliceSpacingWarning(stack([0, 2.5, 5, 7.5, 10]))).toBeNull();
    expect(sliceSpacingWarning(stack([0, 2.5001, 4.9999, 7.5]))).toBeNull();
    expect(sliceSpacingWarning(stack([0, 7]))).toBeNull();
  });
  it('warns, with the range, when a slice is missing', () => {
    expect(sliceSpacingWarning(stack([0, 2.5, 5, 10, 12.5]))).toMatch(/not uniform \(2\.50 to 5\.00 mm/);
  });
  it('is null for one slice: there is no step to measure (the table says so on its own)', () => {
    expect(sliceSpacingWarning(stack([4]))).toBeNull();
    expect(sliceSpacingWarning([])).toBeNull();
  });
  it('warns when every slice lies at one position, also for two slices: the spacing is not known', () => {
    // Copies of one slice: geometryFromImagePlanes falls back to a 1 mm step, which nobody measured.
    for (const n of [2, 6]) {
      const w = sliceSpacingWarning(stack(Array.from({ length: n }, () => 5)));
      expect(w, `${n} slices`).toMatch(/one position/);
      expect(w).toMatch(/spacing is not known/);
    }
    // A step far under a micrometre is the same: rounding in the positions, not a real step.
    expect(sliceSpacingWarning(stack([5, 5.0000001, 5.0000002]))).toMatch(/one position/);
  });
});
