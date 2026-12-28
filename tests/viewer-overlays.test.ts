/**
 * Read-only overlays in the radiology viewer (#258, slice V1): mask outlines
 * on pixel edges, where each finding is drawn, and the annotations the
 * bridge adds. Outline cases are tiny masks whose rings are worked out by
 * hand; the import case is G1's COCO fixture of lung outlines on the shipped
 * chest CT (tests/fixtures/geometry/coco-chest-ct.json, with pycocotools'
 * areas in coco-chest-ct.ref.json).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readCoco } from '../src/lib/geometry/coco';
import { maskOutline } from '../src/lib/geometry/outline';
import { cropMask, polygonArea, rleArea, shapeBox } from '../src/lib/geometry/shapes';
import type { Finding, ImageRef, Mask, Shape } from '../src/lib/geometry/types';
import { annotationStyle, imageIndexOf, OVERLAY_UID_PREFIX, planOverlays, type OverlayImages } from '../src/lib/ohif/overlays';
import { overlayLayers, PRODUCT_STYLES, REFERENCE_STYLE } from '../src/lib/overlays/styles';

/** A row-major mask from rows of "#" and ".", its top-left cell at pixel (ox, oy). */
function maskOf(rows: string[], ox = 0, oy = 0): Mask {
  const w = rows[0]!.length;
  const m = rows.flatMap((r) => [...r].map((c) => (c === '#' ? 1 : 0)));
  return cropMask(m, w, rows.length, ox, oy);
}
const ringsOf = (m: Mask) => maskOutline(m).map((r) => [...r]);
/** Sum of the rings' signed areas (shoelace; clockwise on screen counts positive): the pixels enclosed, holes taken out. */
function enclosed(rings: readonly ArrayLike<number>[]): number {
  let s = 0;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      s += r[2 * i]! * r[2 * j + 1]! - r[2 * j]! * r[2 * i + 1]!;
    }
  }
  return s / 2;
}

describe('mask outline', () => {
  it('is the four corners of a single pixel, in image pixels', () => {
    expect(ringsOf(maskOf(['#'], 10, 20))).toEqual([[11, 20, 11, 21, 10, 21, 10, 20]]);
  });

  it('runs clockwise round a block, corners only', () => {
    expect(ringsOf(maskOf(['###', '###']))).toEqual([[3, 0, 3, 2, 0, 2, 0, 0]]);
  });

  it('follows an L shape (six corners)', () => {
    expect(ringsOf(maskOf(['#.', '##']))).toEqual([[1, 0, 1, 1, 2, 1, 2, 2, 0, 2, 0, 0]]);
  });

  it('outlines a hole as its own ring, anticlockwise', () => {
    const rings = maskOutline(maskOf(['###', '#.#', '###']));
    expect(rings.map((r) => [...r])).toEqual([
      [3, 0, 3, 3, 0, 3, 0, 0],
      [1, 2, 2, 2, 2, 1, 1, 1],
    ]);
    // Outer ring less the hole: 9 − 1 pixels.
    expect(polygonArea({ kind: 'polygon', rings })).toBe(8);
    expect(enclosed(rings)).toBe(8);
  });

  it('keeps pixels that touch only at a corner apart', () => {
    expect(ringsOf(maskOf(['#.', '.#']))).toEqual([
      [1, 0, 1, 1, 0, 1, 0, 0],
      [2, 1, 2, 2, 1, 2, 1, 1],
    ]);
  });

  it('has no ring for an empty mask', () => {
    expect(maskOutline(maskOf(['..']))).toEqual([]);
  });
});

/** A three-image series: SOP UIDs a, b, c; image 1 has a frame of reference and patient geometry. */
const PLANE = {
  imagePositionPatient: [10, 20, 30],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 2,
  columnPixelSpacing: 0.5,
  rows: 196,
  columns: 256,
  frameOfReferenceUID: '1.2.3',
};
const SERIES: OverlayImages = {
  imageIds: ['img:a', 'img:b', 'img:c'],
  sopInstanceUids: ['a', 'b', 'c'],
  planeOf: (id) => (id === 'img:b' ? PLANE : undefined),
};
const SOURCE = { format: 'coco' as const, fileSha256: 'f'.repeat(64), index: 0 };
const finding = (shape: Shape, image: ImageRef = { kind: 'dicom-instance', sopInstanceUid: 'b' }, product = 'reference'): Finding => ({
  id: `${product}:${shape.kind}`,
  image,
  shape,
  product,
  version: '1',
  source: SOURCE,
});
type Ann = { annotationUID: string; metadata: Record<string, unknown>; data: { label: string; handles: { points: number[][] }; contour?: { polyline: number[][]; closed: boolean } } };

describe('where findings are drawn', () => {
  it('finds a DICOM instance, a frame of a multi-frame instance, and a slice by index', () => {
    expect(imageIndexOf({ kind: 'dicom-instance', sopInstanceUid: 'c' }, ['a', 'b', 'c'])).toBe(2);
    expect(imageIndexOf({ kind: 'dicom-instance', sopInstanceUid: 'm', frame: 2 }, ['m', 'm', 'm'])).toBe(1);
    expect(imageIndexOf({ sopInstanceUid: 'x' }, ['a'])).toBe(-1);
    expect(imageIndexOf({ slice: 1 }, ['a', 'b'])).toBe(1);
    expect(imageIndexOf({ slice: 2 }, ['a', 'b'])).toBe(-1);
  });

  it('draws boxes as locked rectangles and polygons as locked closed outlines on their image', () => {
    const layers = overlayLayers(
      [finding({ kind: 'box2d', x0: 0, y0: 0, x1: 2, y1: 1 })],
      [[finding({ kind: 'polygon', rings: [new Float32Array([0, 0, 4, 0, 4, 2])] }, undefined, 'Vendor Alpha')]]
    );
    const plan = planOverlays(layers, SERIES, null, 'r1');
    expect(plan.drawn).toEqual({ reference: 1, 'product-1': 1 });
    expect(plan.firstSlice).toBe(1);
    const [box, poly] = plan.overlays.map((o) => o.annotation as unknown as Ann);
    expect(box).toMatchObject({ annotationUID: `${OVERLAY_UID_PREFIX}r1-reference-0`, isLocked: true, metadata: { toolName: 'RectangleROI', referencedImageId: 'img:b', FrameOfReferenceUID: '1.2.3' } });
    // x 0 → column −0.5 → 10 − 0.25 mm; y 1 → row 0.5 → 20 + 1 mm (bridge-core's convention).
    expect(box!.data.handles.points).toEqual([
      [9.75, 19, 30],
      [10.75, 19, 30],
      [9.75, 21, 30],
      [10.75, 21, 30],
    ]);
    expect(box!.data.label).toBe('Reference');
    expect(poly).toMatchObject({ annotationUID: `${OVERLAY_UID_PREFIX}r1-product-1-0`, metadata: { toolName: 'PlanarFreehandROI', referencedImageId: 'img:b' } });
    expect(poly!.data.contour).toEqual({ closed: true, polyline: [[9.75, 19, 30], [11.75, 19, 30], [11.75, 23, 30]] });
    expect(poly!.data.label).toBe('Product 1');
    expect(JSON.stringify(plan.overlays)).not.toMatch(/Vendor/);
    expect(plan.overlays.map((o) => o.style)).toEqual([REFERENCE_STYLE, PRODUCT_STYLES[0]]);
  });

  it('counts what it cannot draw: 3D boxes, other images, an image-file of another size or with no image opened', () => {
    const plan = planOverlays(
      overlayLayers(
        [
          finding({ kind: 'box3d', i0: 0, j0: 0, k0: 0, i1: 1, j1: 1, k1: 1 }),
          finding({ kind: 'box2d', x0: 0, y0: 0, x1: 1, y1: 1 }, { kind: 'dicom-instance', sopInstanceUid: 'zz' }),
          finding({ kind: 'box2d', x0: 0, y0: 0, x1: 1, y1: 1 }, { kind: 'image-file', imageKey: 'image-1', dims: [256, 196] }),
        ],
        []
      ),
      SERIES,
      null,
      'r'
    );
    expect(plan.overlays).toEqual([]);
    expect(plan.notShown).toEqual({ otherImage: 2, shape: 1 });
    const other = planOverlays(overlayLayers([finding({ kind: 'point', x: 5, y: 5 }, { kind: 'image-file', imageKey: 'k', dims: [512, 512] })], []), SERIES, 1, 'r');
    expect(other.notShown.otherImage).toBe(1);
  });

  it('draws a point as a small square', () => {
    const plan = planOverlays(overlayLayers([finding({ kind: 'point', x: 5, y: 5 }, { kind: 'image-file', imageKey: 'k', dims: [256, 196] })], []), SERIES, 1, 'r');
    expect(plan.overlays).toHaveLength(1);
    expect((plan.overlays[0]!.annotation as unknown as Ann).metadata.toolName).toBe('RectangleROI');
  });

  it('styles each layer in every state the viewer has, with no text box', () => {
    expect(annotationStyle(PRODUCT_STYLES[1]!)).toEqual({
      color: '#E0703A',
      colorHighlighted: '#E0703A',
      colorSelected: '#E0703A',
      colorLocked: '#E0703A',
      lineWidth: 2,
      lineDash: '2,3',
      textBoxVisibility: false,
    });
  });
});

describe('findings imported through G1 (COCO lung outlines on the chest CT)', () => {
  const bytes = readFileSync('tests/fixtures/geometry/coco-chest-ct.json');
  const ref = JSON.parse(readFileSync('tests/fixtures/geometry/coco-chest-ct.ref.json', 'utf8')) as { annotations: { id: number; kind: string; area?: number }[] };
  const read = () =>
    readCoco(JSON.parse(bytes.toString()), {
      file: 'Lung outlines',
      pseudonymise: async (kind, raw) => `${kind}-${createHash('sha256').update(raw).digest('hex').slice(0, 12)}`,
      product: 'reference',
      version: '1',
      fileSha256: createHash('sha256').update(bytes).digest('hex'),
    });

  it('outlines each run-length mask on the pixels pycocotools counts, and boxes each on its bbox', async () => {
    const found = (await read()).findings.map((f) => f.finding);
    const first = found[0]!.image;
    expect(first.kind).toBe('image-file');
    const onFirst = found.filter((f) => JSON.stringify(f.image) === JSON.stringify(first));
    const masks = onFirst.filter((f) => f.shape.kind === 'mask' && f.label === 'lung');
    expect(masks).toHaveLength(2);
    // The image opened is the chest CT's 256 × 196 slice (image 1 of the series here).
    const plan = planOverlays(overlayLayers(masks.map((m) => ({ ...m, shape: shapeBox(m.shape)! })), [masks]), SERIES, 1, 'coco');
    expect(plan.drawn).toEqual({ reference: 2, 'product-1': 2 });
    for (const [i, m] of masks.entries()) {
      const rings = maskOutline(m.shape as Mask);
      // The outline encloses exactly the mask's pixels: pycocotools' area for annotations 1 and 2.
      expect(enclosed(rings)).toBe(rleArea((m.shape as Mask).rle));
      expect(rleArea((m.shape as Mask).rle)).toBe(ref.annotations[i]!.area);
    }
    expect(plan.overlays.filter((o) => o.layer === 'product-1').every((o) => (o.annotation.metadata as { toolName: string }).toolName === 'PlanarFreehandROI')).toBe(true);
  });
});
