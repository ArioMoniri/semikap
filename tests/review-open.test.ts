/**
 * Where a review-queue item opens (#258 slice Q2), and the slice a box file
 * names: the box files of the review e2e test (e2e/fixtures/study-review, lung
 * boxes on slices of the shipped chest CT) and small hand-made findings for
 * the pathology regions.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { readTamiasBoxes } from '../src/lib/geometry/tamias';
import type { Finding, ImageRef } from '../src/lib/geometry/types';
import { planOverlays } from '../src/lib/ohif/overlays';
import { overlayLayers } from '../src/lib/overlays/styles';
import type { EvalUnit } from '../src/lib/study/eval-unit';
import { itemSlides, onSlide, pathologyRegion, radiologyOpen, TASK_FIELD_UM } from '../src/lib/study/review-open';

const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const opts = (product: string) => ({
  file: 'Boxes',
  pseudonymise: (kind: 'case' | 'image', raw: string) => pseudonym(SALT, kind, raw),
  product,
  version: '1',
  fileSha256: 'a'.repeat(64),
  reference: product === 'reference',
  examFields: ['exam_id'],
});
const text = (f: string) => readFileSync(`e2e/fixtures/study-review/${f}`, 'utf8');

const unit = (over: Partial<EvalUnit>): EvalUnit => ({ unitId: 'case-1', clusterId: 'patient-1', level: 'exam', strata: {}, reference: { positive: true }, scores: {}, ...over });

describe('the slice a box file names', () => {
  it('a z column is kept as the image’s slice; an image name alone is not', async () => {
    const r = await readTamiasBoxes(text('reference-boxes.csv'), false, opts('reference'));
    expect(r.findings).toHaveLength(2);
    for (const f of r.findings) expect(f.finding.image).toMatchObject({ kind: 'image-file', dims: [256, 196], slice: 21 });
    const named = await readTamiasBoxes(readFileSync('e2e/fixtures/study-import/product-a-boxes.csv', 'utf8'), false, opts('Product A'));
    for (const f of named.findings) expect('slice' in f.finding.image).toBe(false);
  });

  it('V1’s overlays draw a finding that names its slice on that image, whatever image is open', () => {
    const f = (slice: number | undefined): Finding => ({
      id: `f${slice}`,
      image: { kind: 'image-file', imageKey: 'image-x', dims: [256, 196], ...(slice === undefined ? {} : { slice }) },
      shape: { kind: 'box2d', x0: 10, y0: 10, x1: 20, y1: 20 },
      product: 'reference',
      version: '',
      source: { format: 'tamias-csv', fileSha256: 'a'.repeat(64), index: 0 },
    });
    const ids = Array.from({ length: 41 }, (_, k) => `img-${k}`);
    const images = { imageIds: ids, sopInstanceUids: ids.map(() => undefined), planeOf: () => ({ columns: 256, rows: 196, rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], imagePositionPatient: [0, 0, 0], rowPixelSpacing: 1, columnPixelSpacing: 1 }) as never };
    const plan = planOverlays(overlayLayers([f(21), f(undefined)], []), images, 5, 't');
    expect(plan.overlays.map((o) => o.slice)).toEqual([21, 5]);
    expect(plan.firstSlice).toBe(21);
    // A slice the series does not have is not drawn anywhere.
    expect(planOverlays(overlayLayers([f(99)], []), images, 5, 't').notShown.otherImage).toBe(1);
  });
});

describe('radiology: what the viewer is asked to show', () => {
  it('the reference and each product in plan order, opened at the first finding’s slice', async () => {
    const ref = (await readTamiasBoxes(text('reference-boxes.csv'), false, opts('reference'))).findings.map((x) => x.finding);
    const b = (await readTamiasBoxes(text('product-b-boxes.csv'), false, opts('Product B'))).findings.map((x) => x.finding);
    const u = unit({ reference: { positive: true, findings: ref }, findings: { 'Product B': b.slice(0, 1) } });
    const o = radiologyOpen(u, ['Product A', 'Product B'], new Map(), true);
    expect(o.at).toEqual({ slice: 21 });
    expect(o.reference).toHaveLength(2);
    expect(o.products.map((p) => p.length)).toEqual([0, 1]);
    // Product findings alone: their slice.
    expect(radiologyOpen(unit({ findings: { 'Product B': b.slice(2, 3) } }), [null, 'Product B'], new Map(), true).at).toEqual({ slice: 24 });
  });

  it('blind, before the first look: the slice, and no marks', async () => {
    const ref = (await readTamiasBoxes(text('reference-boxes.csv'), false, opts('reference'))).findings.map((x) => x.finding);
    const o = radiologyOpen(unit({ reference: { positive: true, findings: ref } }), ['A', 'B'], new Map(), false);
    expect(o).toEqual({ reference: [], products: [[], []], at: { slice: 21 } });
  });

  it('a pseudonymous SOP Instance UID is drawn on the series’ own instance, found by its pseudonym', async () => {
    const raw = '1.2.826.0.1.3680043.8.498.1';
    const key = await pseudonym(SALT, 'image', raw);
    const f: Finding = {
      id: 'f',
      image: { kind: 'dicom-instance', sopInstanceUid: key },
      shape: { kind: 'box2d', x0: 1, y0: 1, x1: 5, y1: 5 },
      product: 'reference',
      version: '',
      source: { format: 'tamias-csv', fileSha256: 'a'.repeat(64), index: 0 },
    };
    const o = radiologyOpen(unit({ reference: { positive: true, findings: [f] } }), [], new Map([[key, raw]]), true);
    expect(o.at).toEqual({ sopInstanceUid: raw });
    expect((o.reference[0]!.image as Extract<ImageRef, { kind: 'dicom-instance' }>).sopInstanceUid).toBe(raw);
    // Not in the series shown: not a place to open.
    expect(radiologyOpen(unit({ reference: { positive: true, findings: [f] } }), [], new Map(), true).at).toBeNull();
  });
});

describe('pathology: the region to fit', () => {
  const slide: ImageRef = { kind: 'slide-level0', slideKey: 'slide-1', dims: [2560, 1024], mppX: 4, mppY: 4, mppSource: 'sidecar', reader: 'tamias' };
  const pt = (id: string, x: number, y: number, product = 'A'): Finding => ({ id, image: slide, shape: { kind: 'point', x, y }, product, version: '1', source: { format: 'geojson', fileSha256: 'b'.repeat(64), index: 0 } });
  const box = (id: string, x0: number, y0: number, x1: number, y1: number): Finding => ({ ...pt(id, 0, 0, 'reference'), shape: { kind: 'box2d', x0, y0, x1, y1 } });
  const size = { width: 2560, height: 1024 };
  const u = unit({ unitId: 'slide-1', level: 'slide', reference: { positive: true, findings: [box('r1', 1000, 400, 1400, 600)] }, findings: { A: [pt('p1', 300, 200), pt('p2', 2000, 900)] } });

  it('a finding-level miss: its reference object, padded by a quarter', () => {
    const r = pathologyRegion({ level: 'finding', kind: 'miss', findingId: 'r1', productIndex: 1 }, u, ['A'], 'slide-1', size, { x: 4, y: 4 });
    expect(r.whole).toBe(false);
    expect(r.region).toEqual({ x: 900, y: 350, width: 600, height: 300 });
  });

  it('a finding-level false alarm: the product’s point, at least the task field (500 µm) across', () => {
    const r = pathologyRegion({ level: 'finding', kind: 'false-alarm', findingId: 'p2', productIndex: 1 }, u, ['A'], 'slide-1', size, { x: 4, y: 4 });
    const field = TASK_FIELD_UM / 4;
    expect(r.region).toEqual({ x: 2000 - field / 2, y: 900 - field / 2, width: field, height: field });
  });

  it('a slide-level item: every finding of the slide; with none, the whole slide', () => {
    const r = pathologyRegion({ level: 'unit', kind: 'miss', findingId: null, productIndex: 1 }, u, ['A'], 'slide-1', size, { x: 4, y: 4 });
    expect(r.region).toEqual({ x: 300 - 425, y: 200 - 175, width: 2550, height: 1050 });
    const none = pathologyRegion({ level: 'unit', kind: 'control', findingId: null, productIndex: null }, unit({ unitId: 'slide-1', level: 'slide' }), ['A'], 'slide-1', size, { x: 4, y: 4 });
    expect(none).toEqual({ region: { x: 0, y: 0, width: 2560, height: 1024 }, whole: true });
    // Findings on another slide are not this slide's region.
    expect(pathologyRegion({ level: 'unit', kind: 'miss', findingId: null, productIndex: 1 }, u, ['A'], 'slide-2', size, null).whole).toBe(true);
  });

  it('the slides of an item, and findings moved onto the open slide’s layer key', () => {
    expect(itemSlides({ unitId: 'patient-1', slideIds: ['slide-1', 'slide-2'] })).toEqual(['slide-1', 'slide-2']);
    expect(itemSlides({ unitId: 'slide-1', slideIds: null })).toEqual(['slide-1']);
    const moved = onSlide([pt('a', 1, 1), { ...pt('b', 1, 1), image: { ...slide, slideKey: 'slide-2' } }], 'slide-1', 'open');
    expect(moved.map((f) => [f.id, (f.image as { slideKey: string }).slideKey])).toEqual([['a', 'open']]);
  });
});
