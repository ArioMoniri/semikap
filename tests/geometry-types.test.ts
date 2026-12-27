/**
 * Slice G0 of #258: the shared geometry types (decision 3) and the
 * evaluation unit type describe one radiology exam and one pathology slide.
 * These values are type-annotated, so a type change that breaks either domain
 * shows up here; the runtime checks pin the coordinate convention.
 */
import { describe, expect, it } from 'vitest';
import type {
  Affine4x4,
  Box2D,
  Box3D,
  Finding,
  FindingSource,
  ImageRef,
  Mask,
  Point2D,
  Point3D,
  Polygon,
  Shape,
  Tolerance,
} from '../src/lib/geometry/types';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const source: FindingSource = { format: 'coco', fileSha256: 'a'.repeat(64), index: 0 };

// 1 mm isotropic voxels, origin at LPS (-100, -100, 0).
const affine: Affine4x4 = [1, 0, 0, -100, 0, 1, 0, -100, 0, 0, 1, 0, 0, 0, 0, 1];

const ct: ImageRef = { kind: 'dicom-series', seriesInstanceUid: '1.2.3', affineIjkToLps: affine, dims: [512, 512, 120] };
const mg: ImageRef = { kind: 'dicom-instance', sopInstanceUid: '1.2.3.4' };
const slice: ImageRef = { kind: 'dicom-instance', sopInstanceUid: '1.2.3.5', seriesInstanceUid: '1.2.3', frame: 7 };
const png: ImageRef = { kind: 'image-file', imageKey: 'b'.repeat(64), dims: [1024, 768] };
const slide: ImageRef = {
  kind: 'slide-level0',
  slideKey: 'S-0001',
  dims: [98304, 65536],
  mppX: 0.25,
  mppY: 0.25,
  mppSource: 'file',
  reader: 'tamias',
};

const box: Box2D = { kind: 'box2d', x0: 10, y0: 20, x1: 30, y1: 60 };
const box3: Box3D = { kind: 'box3d', i0: 100, j0: 100, k0: 40, i1: 120, j1: 118, k1: 46 };
const point: Point2D = { kind: 'point', x: 0.5, y: 0.5 };
const point3: Point3D = { kind: 'point3d', i: 110, j: 109, k: 43 };
const polygon: Polygon = { kind: 'polygon', rings: [new Float32Array([0, 0, 10, 0, 10, 10, 0, 10]), new Float32Array([2, 2, 4, 2, 4, 4])] };
// A 2×3 (h×w) mask: column-major runs, zeros first.
const mask: Mask = { kind: 'mask', bbox: { kind: 'box2d', x0: 4, y0: 8, x1: 7, y1: 10 }, rle: { size: [2, 3], counts: [1, 4, 1] } };

const near: Tolerance = { value: 5, unit: 'mm' };
const mitosis: Tolerance = { value: 8, unit: 'um' };

const finding = (id: string, image: ImageRef, shape: Shape, product: string): Finding => ({
  id,
  image,
  shape,
  product,
  version: '1',
  source: { ...source, index: Number(id.slice(1)) },
});

const exam: EvalUnit = {
  unitId: 'E-0001',
  clusterId: 'P-0001',
  level: 'exam',
  strata: { site: 'A' },
  reference: { positive: true, findings: [finding('r0', ct, box3, 'reference')] },
  scores: { vendorA: 0.91, vendorB: null },
  findings: { vendorA: [finding('f1', ct, point3, 'vendorA'), finding('f2', mg, box, 'vendorA'), finding('f3', slice, point, 'vendorA')] },
};

const slideUnit: EvalUnit = {
  unitId: 'S-0001',
  clusterId: 'P-0002',
  level: 'slide',
  strata: { site: 'B', scanner: 'S1' },
  reference: { positive: null },
  scores: { vendorA: 0.12 },
  findings: { vendorA: [finding('f4', slide, polygon, 'vendorA'), finding('f5', slide, mask, 'vendorA'), finding('f6', png, box, 'vendorA')] },
};

describe('geometry types (decision 3)', () => {
  it('stores boxes as corners on a top-left-corner origin', () => {
    expect([box.x1 - box.x0, box.y1 - box.y0]).toEqual([20, 40]);
    // Pixel (0, 0) spans [0, 1): its centre is (0.5, 0.5).
    expect(point).toEqual({ kind: 'point', x: 0.5, y: 0.5 });
  });

  it('crops a mask to its pixel-aligned box: RLE size is [height, width] of the box', () => {
    const { bbox, rle } = mask;
    expect(rle.size).toEqual([bbox.y1 - bbox.y0, bbox.x1 - bbox.x0]);
    const counts = rle.counts as number[];
    expect(counts.reduce((a, b) => a + b, 0)).toBe(rle.size[0] * rle.size[1]);
  });

  it('carries the affine for 3D and the mpp for slides, which mm and um tolerances need', () => {
    expect(ct.kind === 'dicom-series' && ct.affineIjkToLps).toHaveLength(16);
    expect(slide.kind === 'slide-level0' && [slide.mppX, slide.mppY]).toEqual([0.25, 0.25]);
    expect([near.unit, mitosis.unit]).toEqual(['mm', 'um']);
  });
});

describe('EvalUnit', () => {
  it('describes a radiology exam and a pathology slide with a patient cluster', () => {
    expect(exam.clusterId).not.toBe(slideUnit.clusterId);
    expect(exam.findings?.vendorA?.map((f) => f.shape.kind)).toEqual(['point3d', 'box2d', 'point']);
    expect(slideUnit.findings?.vendorA?.map((f) => f.image.kind)).toEqual(['slide-level0', 'slide-level0', 'image-file']);
    expect(exam.scores.vendorB).toBeNull();
    expect(slideUnit.reference.positive).toBeNull();
  });
});
