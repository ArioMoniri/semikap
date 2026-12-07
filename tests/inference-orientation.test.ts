import { describe, expect, it } from 'vitest';
import {
  affineSpacing,
  axisCodes,
  isModelOrientation,
  lpsAffineToRas,
  modelInput,
  reorientVolume,
} from '../src/lib/inference/orientation';
import { resampleLabelsToGeometry } from '../src/lib/ohif/bridge-core';
import {
  affineRasToLps,
  geometryFromImagePlanes,
  geometryToAffine,
  voxelToWorld,
  type Affine,
  type ImagePlane,
  type Vec3,
  type VolumeGeometry,
} from '../src/lib/ohif/geometry';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';

/** Volume whose voxel values are unique ids 1..n (a bijection check). */
function ids(dims: Vec3) {
  const n = dims[0] * dims[1] * dims[2];
  return Uint16Array.from({ length: n }, (_, i) => i + 1);
}

/** RAS geometry (LPS VolumeGeometry) of a voxel→RAS affine. */
function geometryOfRas(affineRas: Affine, dims: Vec3): VolumeGeometry {
  const lps = affineRasToLps(affineRas);
  const spacing = affineSpacing(lps);
  const direction = [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => lps[r]![c]! / spacing[c]!));
  return { dims, spacing, origin: [lps[0]![3]!, lps[1]![3]!, lps[2]![3]!], direction };
}

function rotZ(deg: number): number[][] {
  const t = (deg * Math.PI) / 180;
  return [
    [Math.cos(t), -Math.sin(t), 0],
    [Math.sin(t), Math.cos(t), 0],
    [0, 0, 1],
  ];
}

/** Affine = R · diag(flip·spacing) with columns permuted, plus origin. */
function affine(rot: number[][], cols: Array<[number, number]>, origin: Vec3): Affine {
  // cols[c] = [world axis of the unrotated column, signed spacing]
  const base = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (cols[c]![0] === r ? cols[c]![1] : 0)));
  const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => rot[r]!.reduce((s, v, k) => s + v * base[k]![c]!, 0)));
  return [...m.map((row, r) => [...row, origin[r]!]), [0, 0, 0, 1]];
}

const CASES: Array<{ name: string; dims: Vec3; affineRas: Affine }> = [
  { name: 'plain RAS', dims: [4, 3, 5], affineRas: affine(rotZ(0), [[0, 1], [1, 1], [2, 2]], [0, 0, 0]) },
  { name: 'LPS (DICOM-like)', dims: [4, 3, 5], affineRas: affine(rotZ(0), [[0, -0.8], [1, -0.8], [2, 2.5]], [10, 20, -30]) },
  { name: 'flipped and permuted (PIR)', dims: [3, 5, 4], affineRas: affine(rotZ(0), [[1, -1.5], [2, -2], [0, 0.7]], [5, -7, 9]) },
  { name: 'oblique 25° and flipped', dims: [5, 4, 3], affineRas: affine(rotZ(25), [[0, -1], [1, 1.2], [2, -3]], [1, 2, 3]) },
  { name: 'oblique 40°, permuted', dims: [4, 5, 3], affineRas: affine(rotZ(-40), [[1, 0.9], [0, -1.1], [2, 2]], [-4, 0, 12]) },
];

describe('orientation codes', () => {
  it('validates manifest values', () => {
    for (const ok of ['native', 'RAS', 'LPS', 'LAS', 'RAI', 'PIR']) expect(isModelOrientation(ok)).toBe(true);
    for (const bad of ['', 'RRS', 'XYZ', 'ras', 'RA', 3]) expect(isModelOrientation(bad)).toBe(false);
  });

  it('reads axis codes from affines (closest anatomical direction)', () => {
    expect(axisCodes(CASES[0]!.affineRas)).toBe('RAS');
    expect(axisCodes(CASES[1]!.affineRas)).toBe('LPS');
    expect(axisCodes(CASES[2]!.affineRas)).toBe('PIR');
    expect(axisCodes(CASES[3]!.affineRas)).toBe('LAI');
  });
});

describe('reorientVolume', () => {
  for (const c of CASES) {
    for (const code of ['RAS', 'LPS', 'LAS', 'RAI']) {
      it(`${c.name} → ${code}: same voxels at the same world positions`, () => {
        const vol = { voxels: ids(c.dims), dims: c.dims, affineRas: c.affineRas };
        const out = reorientVolume(vol, code);
        expect(axisCodes(out.affineRas)).toBe(code);
        expect(affineSpacing(out.affineRas).map((s) => +s.toFixed(9)).sort()).toEqual(
          affineSpacing(c.affineRas).map((s) => +s.toFixed(9)).sort()
        );
        // Every output voxel holds the source voxel at the same world point.
        const inv = invert(c.affineRas);
        for (let k = 0; k < out.dims[2]; k++)
          for (let j = 0; j < out.dims[1]; j++)
            for (let i = 0; i < out.dims[0]; i++) {
              const w = voxelToWorld(out.affineRas, [i, j, k]);
              const s = voxelToWorld(inv, w).map((x) => Math.round(x));
              const id = s[0]! + c.dims[0] * (s[1]! + c.dims[1] * s[2]!) + 1;
              expect(out.voxels[i + out.dims[0] * (j + out.dims[1] * k)]).toBe(id);
            }
      });
    }

    it(`${c.name}: a model mask on the RAS grid maps back onto the source grid exactly`, () => {
      const vol = { voxels: ids(c.dims), dims: c.dims, affineRas: c.affineRas };
      const model = reorientVolume(vol, 'RAS', (n) => new Uint16Array(n));
      const back = resampleLabelsToGeometry(
        { labels: model.voxels as Uint16Array, dims: model.dims, affineRas: model.affineRas },
        geometryOfRas(c.affineRas, c.dims)
      );
      expect(Array.from(back)).toEqual(Array.from(vol.voxels));
    });
  }
});

describe('NIfTI source vs OHIF display grid', () => {
  for (const c of CASES) {
    it(`${c.name}: native-order output maps onto the converted DICOM series one-to-one`, () => {
      const vol = { voxels: new Int16Array(c.dims[0] * c.dims[1] * c.dims[2]), dims: c.dims, affineRas: c.affineRas };
      let u = 0;
      const series = volumeToDicomSeries(vol, { name: 'x.nii', uid: () => `2.25.${++u}`, modality: 'CT' });
      // OHIF sorts instances by position along the slice normal (descending).
      const planes: ImagePlane[] = series.instances.map(({ metadata: m }) => {
        const iop = m.ImageOrientationPatient as number[];
        const ps = m.PixelSpacing as number[];
        return {
          imagePositionPatient: m.ImagePositionPatient as Vec3,
          rowCosines: iop.slice(0, 3) as Vec3,
          columnCosines: iop.slice(3, 6) as Vec3,
          rowPixelSpacing: ps[0]!,
          columnPixelSpacing: ps[1]!,
          rows: m.Rows as number,
          columns: m.Columns as number,
        };
      });
      const n = cross(planes[0]!.rowCosines, planes[0]!.columnCosines);
      planes.sort((a, b) => dot(b.imagePositionPatient, n) - dot(a.imagePositionPatient, n));
      const ohif = geometryFromImagePlanes(planes);
      const labels = ids(c.dims);
      const mapped = resampleLabelsToGeometry({ labels, dims: c.dims, affineRas: c.affineRas }, ohif);
      // A bijection: every source voxel lands on exactly one display voxel.
      expect([...mapped].sort((a, b) => a - b)).toEqual([...labels]);
      // And at the same world position.
      const toRas = lpsAffineToRas(geometryToAffine(ohif));
      const inv = invert(c.affineRas);
      for (let v = 0; v < mapped.length; v += 7) {
        const i = v % ohif.dims[0];
        const j = Math.floor(v / ohif.dims[0]) % ohif.dims[1];
        const k = Math.floor(v / (ohif.dims[0] * ohif.dims[1]));
        const s = voxelToWorld(inv, voxelToWorld(toRas, [i, j, k])).map((x) => Math.round(x));
        expect(mapped[v]).toBe(s[0]! + c.dims[0] * (s[1]! + c.dims[1] * s[2]!) + 1);
      }
    });
  }
});

describe('DICOM series (OHIF LPS volume) through an RAS model', () => {
  it('reorients OHIF voxels to RAS and maps the output back exactly', () => {
    // Axial CT as OHIF shows it: x→L, y→P, slices head first (k → inferior).
    const g: VolumeGeometry = { dims: [6, 5, 4], spacing: [0.7, 0.7, 2.5], origin: [-100, -120, 50], direction: [1, 0, 0, 0, 1, 0, 0, 0, -1] };
    const ohifRas = lpsAffineToRas(geometryToAffine(g));
    expect(axisCodes(ohifRas)).toBe('LPI');
    const vol = { voxels: ids(g.dims), dims: g.dims, affineRas: ohifRas };
    const model = reorientVolume(vol, 'RAS', (n) => new Uint16Array(n));
    expect(axisCodes(model.affineRas)).toBe('RAS');
    // RAS voxel 0 is the left-most, posterior-most, inferior-most voxel: OHIF (5, 4, 3).
    expect(model.voxels[0]).toBe(5 + 6 * 4 + 30 * 3 + 1);
    const back = resampleLabelsToGeometry({ labels: model.voxels as Uint16Array, dims: model.dims, affineRas: model.affineRas }, g);
    expect(Array.from(back)).toEqual(Array.from(vol.voxels));
  });
});

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}
function dot(a: readonly number[], b: readonly number[]) {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}
function invert(m: Affine): Affine {
  const a = m.map((row, r) => [...row, ...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0))]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    [a[c], a[p]] = [a[p]!, a[c]!];
    const d = a[c]![c]!;
    for (let k = 0; k < 8; k++) a[c]![k]! /= d;
    for (let r = 0; r < 4; r++) if (r !== c) {
      const f = a[r]![c]!;
      for (let k = 0; k < 8; k++) a[r]![k]! -= f * a[c]![k]!;
    }
  }
  return a.map((row) => row.slice(4));
}

describe('modelInput', () => {
  const c = CASES[3]!;
  const vol = { voxels: Int16Array.from(ids(c.dims)), dims: c.dims, affineRas: c.affineRas };

  it('hands native sources through untouched', () => {
    const m = modelInput(vol, 'native');
    expect(m.voxels).toBe(vol.voxels);
    expect(m.dims).toEqual(c.dims);
    expect(m.axes).toBe('LAI');
    expect(m.spacing.map((s) => +s.toFixed(6))).toEqual([1, 1.2, 3]);
  });

  it('reorients to the declared code and reports the model grid', () => {
    const m = modelInput(vol, 'RAS');
    expect(m.axes).toBe('RAS');
    expect(m.voxels).toBeInstanceOf(Float32Array);
    expect(m.origin).toEqual([m.affineRas[0]![3], m.affineRas[1]![3], m.affineRas[2]![3]]);
  });
});
