/**
 * Coordinate frames (#258, decision 3, slice G1): property tests that the
 * conversions invert, and that the half-pixel origin rules hold.
 *
 * Random values come from a fixed-seed generator, so a failure repeats. Where
 * floating point can be exact (dyadic values: multiples of 1/1024 below
 * 2^20) the tests ask for exact equality; the affine round trip asks for
 * 1e-9 mm, which is what double precision gives.
 *
 * The 3D fixture affine is the shipped real chest CT's (examples/real/
 * chest_ct.nii.gz, 256 × 196 × 41 at 1.316406 × 1.316406 × 5 mm), from its
 * NIfTI header (nibabel 5: img.affine), turned from RAS to LPS and from the
 * voxel-centre origin to the corner origin of geometry/types.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  centreIndexToCorner,
  cornerToCentreIndex,
  denormalize,
  fromCorners,
  invertAffine,
  lpsToVoxel,
  normalize,
  physicalDistance,
  pixelAt,
  pixelCentre,
  spacingOf,
  toCorners,
  toleranceInPixels,
  toleranceProblem,
  voxelToLps,
} from '../src/lib/geometry/frame';
import { boxCornersAsIndices } from '../src/lib/boxes/coords';
import { rasterisePolygons, rleArea } from '../src/lib/geometry/shapes';
import type { Affine4x4, Box2D } from '../src/lib/geometry/types';

/** Mulberry32: a small fixed-seed generator. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(258);
/** A dyadic number: k / 1024 with |k| < 2^30, so sums and differences are exact in doubles. */
const dyadic = (max = 4096) => Math.floor(R() * max * 1024) / 1024;
const N = 2000;

// Chest CT, nibabel img.affine (RAS, voxel centres):
//   [[-1.31640601, 0, 0, 161.77090454], [0, -1.31640601, 0, 131.31152344], [0, 0, 5, -190], [0, 0, 0, 1]]
// LPS = diag(-1, -1, 1) · RAS; corner origin: subtract half a voxel along each axis before the affine.
const RAS = [-1.31640601, 0, 0, 161.77090454, 0, -1.31640601, 0, 131.31152344, 0, 0, 5, -190];
const CT_LPS_CENTRE: number[] = [-RAS[0]!, -RAS[1]!, -RAS[2]!, -RAS[3]!, -RAS[4]!, -RAS[5]!, -RAS[6]!, -RAS[7]!, RAS[8]!, RAS[9]!, RAS[10]!, RAS[11]!, 0, 0, 0, 1];
const CT: Affine4x4 = (() => {
  const m = [...CT_LPS_CENTRE];
  for (let r = 0; r < 3; r++) m[r * 4 + 3] = m[r * 4 + 3]! - 0.5 * (m[r * 4]! + m[r * 4 + 1]! + m[r * 4 + 2]!);
  return m as unknown as Affine4x4;
})();

describe('box order and units invert', () => {
  it('xywh → corners → xywh is exact on dyadic values, and so is xyxy', () => {
    for (let n = 0; n < N; n++) {
      const a: [number, number, number, number] = [dyadic(), dyadic(), dyadic() + 1 / 1024, dyadic() + 1 / 1024];
      const c = toCorners(a, 'xywh');
      const b: Box2D = { kind: 'box2d', x0: c[0], y0: c[1], x1: c[2], y1: c[3] };
      expect(fromCorners(b, 'xywh')).toEqual(a);
      expect(toCorners(fromCorners(b, 'xyxy'), 'xyxy')).toEqual(c);
    }
  });

  it('normalised → pixels → normalised gives the pixel value back exactly for pixels with up to six decimals', () => {
    for (let n = 0; n < N; n++) {
      const dims: [number, number] = [1 + Math.floor(R() * 100000), 1 + Math.floor(R() * 100000)];
      const px: [number, number, number, number] = [0, 1, 0, 1].map((k) => Math.round(R() * dims[k]! * 1e6) / 1e6) as [number, number, number, number];
      expect(denormalize(normalize(px, dims), dims)).toEqual(px);
    }
  });

  it('gives the same corners for the shipped chest CT slice in px, normalised units and xywh', () => {
    const dims: [number, number] = [256, 196];
    const xywh: [number, number, number, number] = [50, 32, 68, 122];
    const fromPx = toCorners(xywh, 'xywh');
    const fromNorm = denormalize([50 / 256, 32 / 196, 118 / 256, 154 / 196], dims);
    expect(fromNorm).toEqual(fromPx);
  });
});

describe('half-pixel origin rules', () => {
  it('pixel i holds [i, i + 1): its centre is i + 0.5 and its left edge belongs to it', () => {
    for (let n = 0; n < N; n++) {
      const i = Math.floor(R() * 200000) - 100000;
      expect(pixelAt(pixelCentre(i))).toBe(i);
      expect(pixelAt(i)).toBe(i);
      expect(pixelAt(i + 1 - 2 ** -20)).toBe(i);
      expect(pixelAt(i + 1)).toBe(i + 1);
    }
  });

  it('the centre index and the corner coordinate differ by exactly half a pixel, both ways', () => {
    for (let n = 0; n < N; n++) {
      const x = dyadic(1e5) - 5e4;
      expect(centreIndexToCorner(cornerToCentreIndex(x))).toBe(x);
      expect(cornerToCentreIndex(pixelCentre(Math.floor(x)))).toBe(Math.floor(x));
    }
  });

  it('agrees with the viewer drawing rule: a box on pixel (i, j) has its top-left corner at index (i - 0.5, j - 0.5)', () => {
    for (let n = 0; n < 200; n++) {
      const i = Math.floor(R() * 512);
      const j = Math.floor(R() * 512);
      const [tl, , , br] = boxCornersAsIndices({ kind: 'box2d', x0: i, y0: j, x1: i + 1, y1: j + 1 });
      expect(tl).toEqual([cornerToCentreIndex(i), cornerToCentreIndex(j)]);
      expect(br).toEqual([cornerToCentreIndex(i + 1), cornerToCentreIndex(j + 1)]);
    }
  });

  it('a box from corner (i, j) to (i + 1, j + 1) rasterises to exactly that one pixel', () => {
    for (let n = 0; n < 200; n++) {
      const i = Math.floor(R() * 1000);
      const j = Math.floor(R() * 1000);
      const m = rasterisePolygons([[new Float32Array([i, j, i + 1, j, i + 1, j + 1, i, j + 1])]]);
      expect(m.bbox).toEqual({ kind: 'box2d', x0: i, y0: j, x1: i + 1, y1: j + 1 });
      expect(rleArea(m.rle)).toBe(1);
    }
  });
});

describe('voxel ↔ LPS on the chest CT affine', () => {
  it('voxel → LPS → voxel within 1e-9 voxels, and LPS → voxel → LPS within 1e-9 mm', () => {
    for (let n = 0; n < N; n++) {
      const ijk: [number, number, number] = [R() * 256, R() * 196, R() * 41];
      const back = lpsToVoxel(voxelToLps(ijk, CT), CT);
      back.forEach((v, k) => expect(Math.abs(v - ijk[k]!)).toBeLessThan(1e-9));
      const p: [number, number, number] = [R() * 400 - 200, R() * 400 - 200, R() * 300 - 250];
      voxelToLps(lpsToVoxel(p, CT), CT).forEach((v, k) => expect(Math.abs(v - p[k]!)).toBeLessThan(1e-9));
    }
  });

  it('puts the centre of voxel (0, 0, 0) where NIfTI puts voxel index 0, half a voxel from the corner', () => {
    const centre = voxelToLps([0.5, 0.5, 0.5], CT);
    expect(centre[0]).toBeCloseTo(-161.77090454, 9);
    expect(centre[1]).toBeCloseTo(-131.31152344, 9);
    expect(centre[2]).toBeCloseTo(-190, 9);
    const corner = voxelToLps([0, 0, 0], CT);
    expect(centre[0] - corner[0]).toBeCloseTo(1.31640601 / 2, 9);
    expect(centre[2] - corner[2]).toBeCloseTo(2.5, 9);
  });

  it('inverts the affine to the identity product', () => {
    const inv = invertAffine(CT);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += CT[r * 4 + k]! * inv[k * 4 + c]!;
        expect(s).toBeCloseTo(r === c ? 1 : 0, 12);
      }
    }
    expect(() => invertAffine([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toThrow('cannot be inverted');
  });
});

describe('tolerances: mm or µm, or px only without spacing', () => {
  const slide = { kind: 'slide-level0', slideKey: 'slide-1', dims: [2560, 1024], mppX: 4.0, mppY: 4.0, mppSource: 'file', reader: 'tamias' } as const;
  const series = { kind: 'dicom-series', seriesInstanceUid: 's', affineIjkToLps: CT, dims: [256, 196, 41] } as const;

  it('reads the spacing from the slide (µm) and the series affine (mm)', () => {
    expect(spacingOf(slide)).toEqual({ x: 4, y: 4, unit: 'um' });
    const s = spacingOf(series)!;
    expect(s.unit).toBe('mm');
    expect(s.x).toBeCloseTo(1.31640601, 9);
    expect(spacingOf({ kind: 'image-file', imageKey: 'k', dims: [256, 196] })).toBeNull();
  });

  it('turns 75 µm into pixels at 4 µm per pixel, and 7.5 mm at the CT spacing', () => {
    expect(toleranceInPixels({ value: 75, unit: 'um' }, spacingOf(slide))).toEqual({ x: 18.75, y: 18.75 });
    expect(toleranceInPixels({ value: 7.5, unit: 'mm' }, spacingOf(series)).x).toBeCloseTo(7.5 / 1.31640601, 9);
    expect(physicalDistance({ x: 0, y: 0 }, { x: 3, y: 4 }, spacingOf(slide)!)).toBe(20);
  });

  it('refuses px when there is a spacing, a physical unit without one, and the wrong physical unit', () => {
    expect(toleranceProblem({ value: 5, unit: 'px' }, spacingOf(slide))).toMatch('give the tolerance in µm, not pixels');
    expect(toleranceProblem({ value: 5, unit: 'px' }, null)).toBeNull();
    expect(toleranceProblem({ value: 5, unit: 'mm' }, null)).toMatch('no physical spacing');
    expect(toleranceProblem({ value: 5, unit: 'mm' }, spacingOf(slide))).toMatch('spacing is in µm');
    expect(() => toleranceInPixels({ value: 5, unit: 'um' }, null)).toThrow('Tolerance: the image has no physical spacing');
  });
});
