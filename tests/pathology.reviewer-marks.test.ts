/**
 * Reviewer marks (#287 PV3): measures in µm for square and non-square
 * pixels, shapes drawn on a turned or mirrored view, fixed-area regions,
 * counts inside a shape, undo and redo, and GeoJSON out and back in through
 * the one GeoJSON reader. Hand-worked values on tiny shapes.
 */
import { describe, expect, it } from 'vitest';
import {
  COUNT_CLASSES,
  REGION_PRESETS,
  addFreehandPoint,
  areaText,
  commit,
  countAll,
  countsIn,
  dragToLevel0,
  ellipsePerimeter,
  emptyHistory,
  marksForDrawing,
  marksFromFindings,
  marksToGeoJson,
  measureMark,
  markContains,
  nextMarkId,
  perimeterText,
  redo,
  regionRadii,
  undo,
  type ReviewerMark,
  type ShapeMark,
} from '../src/lib/pathology/reviewer-marks';
import { ORIENTATIONS, applyAffine, invertAffine, viewTransform } from '../src/lib/pathology/view-transform';
import { packFindings } from '../src/lib/pathology/vector-layer';
import { readOverlayFile, type OverlaySlide } from '../src/lib/pathology/vector-load';

const ANISO = { x: 0.5, y: 0.25 };

describe('measures', () => {
  it('a rectangle: µm² and µm with x by mppX and y by mppY', () => {
    const m: ShapeMark = { id: 1, kind: 'rect', x0: 10, y0: 20, x1: 110, y1: 60, note: null };
    // 100 × 40 px at 0.5 × 0.25 µm/px is 50 × 10 µm.
    const me = measureMark(m, ANISO);
    expect(me.areaPx).toBe(4000);
    expect(me.areaUm2).toBeCloseTo(500, 9);
    expect(me.perimeterUm).toBeCloseTo(120, 9);
    expect(me.perimeterPx).toBe(280);
  });

  it('a polygon: shoelace area and edge lengths in µm', () => {
    // A right triangle with legs 30 px (x) and 40 px (y).
    const m: ShapeMark = { id: 1, kind: 'polygon', pts: [0, 0, 30, 0, 0, 40], freehand: false, note: null };
    const sq = measureMark(m, { x: 2, y: 2 });
    expect(sq.areaUm2).toBeCloseTo(600 * 4, 9);
    expect(sq.perimeterUm).toBeCloseTo((30 + 40 + 50) * 2, 9);
    // Non-square: legs 15 µm and 10 µm, hypotenuse √(15² + 10²).
    const an = measureMark(m, ANISO);
    expect(an.areaUm2).toBeCloseTo(75, 9);
    expect(an.perimeterUm).toBeCloseTo(15 + 10 + Math.hypot(15, 10), 9);
  });

  it('the polygon area does not depend on the winding', () => {
    const cw: ShapeMark = { id: 1, kind: 'polygon', pts: [0, 0, 0, 40, 30, 0], freehand: true, note: null };
    expect(measureMark(cw, ANISO).areaUm2).toBeCloseTo(75, 9);
  });

  it('an ellipse: π·a·b in µm, and a circle in µm on non-square pixels', () => {
    const e: ShapeMark = { id: 1, kind: 'ellipse', cx: 0, cy: 0, rx: 20, ry: 40, note: null };
    const me = measureMark(e, ANISO);
    // 20 px × 0.5 = 10 µm, 40 px × 0.25 = 10 µm: a circle of radius 10 µm.
    expect(me.areaUm2).toBeCloseTo(Math.PI * 100, 9);
    expect(me.perimeterUm).toBeCloseTo(2 * Math.PI * 10, 9);
  });

  it('Ramanujan’s perimeter is within 1e-4 of a numeric integral', () => {
    const a = 30;
    const b = 7;
    let s = 0;
    const n = 200_000;
    for (let k = 0; k < n; k++) {
      const t0 = (2 * Math.PI * k) / n;
      const t1 = (2 * Math.PI * (k + 1)) / n;
      s += Math.hypot(a * (Math.cos(t1) - Math.cos(t0)), b * (Math.sin(t1) - Math.sin(t0)));
    }
    expect(Math.abs(ellipsePerimeter(a, b) - s) / s).toBeLessThan(1e-4);
  });

  it('without the resolution, pixels only', () => {
    const m: ShapeMark = { id: 1, kind: 'rect', x0: 0, y0: 0, x1: 10, y1: 10, note: null };
    const me = measureMark(m, null);
    expect(me.areaUm2).toBeNull();
    expect(areaText(me)).toBe('100 px²');
    expect(perimeterText(me)).toBe('40 px');
  });

  it('words: µm² below 0.1 mm², then mm²', () => {
    expect(areaText({ areaPx: 0, perimeterPx: 0, areaUm2: 12_345, perimeterUm: 0 })).toBe('12,345 µm²');
    expect(areaText({ areaPx: 0, perimeterPx: 0, areaUm2: 2_000_000, perimeterUm: 0 })).toBe('2.000 mm²');
    expect(perimeterText({ areaPx: 0, perimeterPx: 0, areaUm2: 0, perimeterUm: 25_000 })).toBe('25.00 mm');
  });
});

describe('fixed-area regions', () => {
  it('the presets are the areas the issue lists, in mm²', () => {
    expect(REGION_PRESETS.map((p) => [p.id, p.mm2])).toEqual([
      ['breast', 1.96],
      ['meningioma', 1.6],
      ['net', 2],
      ['gist', 5],
    ]);
  });

  for (const mpp of [{ x: 4, y: 4 }, ANISO, { x: 0.2527, y: 0.2531 }]) {
    it(`a region of 2 mm² measures 2 mm² at ${mpp.x} × ${mpp.y} µm/px`, () => {
      const { rx, ry } = regionRadii(2, mpp);
      const m: ShapeMark = { id: 1, kind: 'ellipse', cx: 500, cy: 500, rx, ry, note: null, region: { mm2: 2, name: 'NET' } };
      expect(measureMark(m, mpp).areaUm2! / 1e6).toBeCloseTo(2, 12);
      // A circle on the tissue: the same radius in µm along x and y.
      expect(rx * mpp.x).toBeCloseTo(ry * mpp.y, 9);
    });
  }
});

describe('shapes drawn on a turned or mirrored view', () => {
  const g = { scale: 0.5, originX: 40, originY: -30, pivotX: 400, pivotY: 300, mirrorX: 400 };
  for (const o of ORIENTATIONS) {
    it(`${o.rotation}°${o.mirrored ? ', mirrored' : ''}: a drag gives the level-0 box under it, with the same area`, () => {
      const m = viewTransform(g, o);
      const inv = invertAffine(m);
      const r = dragToLevel0(inv, [100, 120], [180, 160]);
      // Its corners map back to the corners of the dragged screen box.
      const corners = [
        applyAffine(m, r.x0, r.y0),
        applyAffine(m, r.x1, r.y0),
        applyAffine(m, r.x1, r.y1),
        applyAffine(m, r.x0, r.y1),
      ].map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);
      const xs = new Set(corners.map((c) => c[0]));
      const ys = new Set(corners.map((c) => c[1]));
      expect([...xs].sort((a, b) => a - b)).toEqual([100, 180]);
      expect([...ys].sort((a, b) => a - b)).toEqual([120, 160]);
      // 80 × 40 screen px at 0.5 screen px per level-0 px.
      const mark: ShapeMark = { id: 1, kind: 'rect', ...r, note: null };
      expect(measureMark(mark, { x: 1, y: 1 }).areaUm2).toBeCloseTo((80 * 40) / 0.25, 6);
    });
  }
});

describe('counts', () => {
  const marks: ReviewerMark[] = [
    { id: 1, kind: 'point', cls: 'counted', x: 5, y: 5 },
    { id: 2, kind: 'point', cls: 'counted', x: 50, y: 50 },
    { id: 3, kind: 'point', cls: 'negative', x: 9, y: 1 },
    { id: 4, kind: 'point', cls: 'excluded', x: 10, y: 10 },
  ];
  it('by class inside a rectangle (its edge counts), an ellipse and a polygon', () => {
    expect(countsIn({ id: 9, kind: 'rect', x0: 0, y0: 0, x1: 10, y1: 10, note: null }, marks)).toEqual({ counted: 1, negative: 1, excluded: 1 });
    expect(countsIn({ id: 9, kind: 'ellipse', cx: 5, cy: 5, rx: 5, ry: 5, note: null }, marks)).toEqual({ counted: 1, negative: 0, excluded: 0 });
    expect(countsIn({ id: 9, kind: 'polygon', pts: [0, 0, 60, 0, 60, 40], freehand: false, note: null }, marks)).toEqual({ counted: 0, negative: 1, excluded: 0 });
    expect(countAll(marks)).toEqual({ counted: 2, negative: 1, excluded: 1 });
  });

  it('a polygon with a notch keeps the notch out', () => {
    const u: ShapeMark = { id: 9, kind: 'polygon', pts: [0, 0, 30, 0, 30, 30, 20, 30, 20, 10, 10, 10, 10, 30, 0, 30], freehand: false, note: null };
    expect(markContains(u, 15, 20)).toBe(false);
    expect(markContains(u, 5, 20)).toBe(true);
  });

  it('each class has its own marker shape', () => {
    expect(new Set(COUNT_CLASSES.map((c) => c.marker)).size).toBe(3);
  });
});

describe('freehand', () => {
  it('keeps a vertex only every minStep level-0 pixels', () => {
    let pts: number[] = [];
    for (let x = 0; x <= 10; x += 0.5) pts = addFreehandPoint(pts, x, 0, 2);
    expect(pts).toEqual([0, 0, 2, 0, 4, 0, 6, 0, 8, 0, 10, 0]);
  });
});

describe('undo and redo', () => {
  it('steps back and forward; a new mark clears redo', () => {
    let h = emptyHistory();
    const a: ReviewerMark = { id: 1, kind: 'point', cls: 'counted', x: 1, y: 1 };
    const b: ReviewerMark = { id: 2, kind: 'point', cls: 'negative', x: 2, y: 2 };
    h = commit(h, [a]);
    h = commit(h, [a, b]);
    h = undo(h);
    expect(h.present).toEqual([a]);
    h = redo(h);
    expect(h.present).toEqual([a, b]);
    h = undo(undo(h));
    expect(h.present).toEqual([]);
    expect(undo(h)).toBe(h);
    h = commit(h, [b]);
    expect(h.future).toEqual([]);
    expect(redo(h)).toBe(h);
    expect(nextMarkId([a, b])).toBe(3);
  });
});

describe('drawing', () => {
  it('shapes on one layer, points on one layer per class', () => {
    const marks: ReviewerMark[] = [
      { id: 1, kind: 'point', cls: 'counted', x: 1, y: 1 },
      { id: 2, kind: 'point', cls: 'excluded', x: 2, y: 2 },
      { id: 3, kind: 'rect', x0: 0, y0: 0, x1: 4, y1: 4, note: null },
      { id: 4, kind: 'ellipse', cx: 10, cy: 10, rx: 3, ry: 2, note: 'artefact' },
    ];
    const d = marksForDrawing(marks, [100, 100]);
    const packed = packFindings(d.shapes, { slideKey: 'reviewer', mppX: null, mppY: null });
    expect(packed.boxes.length / 4).toBe(1);
    expect(packed.polygons).toBe(1);
    expect(d.points.counted).toHaveLength(1);
    expect(d.points.excluded).toHaveLength(1);
    expect(d.points.negative).toHaveLength(0);
  });
});

describe('GeoJSON out and back in', () => {
  // The example colon slide: 2560 × 1024 px at 4 µm/px.
  const slide: OverlaySlide = { slideKey: 'open-slide-1', width: 2560, height: 1024, mppX: 4, mppY: 4, mppSource: 'sidecar', format: 'jpg' };
  const marks: ReviewerMark[] = [
    { id: 1, kind: 'point', cls: 'counted', x: 100.5, y: 200.25 },
    { id: 2, kind: 'point', cls: 'negative', x: 110, y: 210 },
    { id: 3, kind: 'point', cls: 'excluded', x: 120, y: 220 },
    { id: 4, kind: 'rect', x0: 10, y0: 20, x1: 110, y1: 60, note: 'missed' },
    { id: 5, kind: 'polygon', pts: [300, 300, 400, 300, 350, 380], freehand: true, note: null },
    { id: 6, kind: 'ellipse', cx: 1000, cy: 500, rx: 88, ry: 88, note: 'unsure', region: { mm2: 0.1, name: null } },
  ];

  it('writes QuPath-style annotations: closed rings, classes, measurements', () => {
    const fc = marksToGeoJson(marks, { x: 4, y: 4 }) as { features: { geometry: { type: string; coordinates: number[][][] }; properties: Record<string, unknown> }[] };
    expect(fc.features).toHaveLength(6);
    for (const f of fc.features) expect(f.properties['objectType']).toBe('annotation');
    expect(fc.features.slice(0, 3).map((f) => (f.properties['classification'] as { name: string }).name)).toEqual(['Counted', 'Negative', 'Excluded']);
    const rect = fc.features[3]!;
    const ring = rect.geometry.coordinates[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect((rect.properties['classification'] as { name: string }).name).toBe('Missed object');
    expect(rect.properties['measurements']).toEqual({ 'Area µm^2': 64_000, 'Perimeter µm': 1120 });
    expect(fc.features[5]!.geometry.coordinates[0]).toHaveLength(129);
  });

  it('reads back through the GeoJSON reader as the same marks', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(marksToGeoJson(marks, { x: 4, y: 4 })));
    const read = await readOverlayFile({ kind: 'file', bytes, name: 'marks.geojson', units: 'px', reference: false, slide });
    const back = marksFromFindings(read.findings, 1);
    expect(back.otherClass).toBe(0);
    expect(back.holes).toBe(0);
    expect(back.marks.slice(0, 3)).toEqual(marks.slice(0, 3));
    expect(back.marks[3]).toEqual(marks[3]);
    const poly = back.marks[4]!;
    expect(poly).toMatchObject({ kind: 'polygon', pts: [300, 300, 400, 300, 350, 380], note: null });
    // The ellipse comes back as its 128-corner outline, within 0.05 % of its area.
    const e = back.marks[5]!;
    expect(e).toMatchObject({ kind: 'polygon', note: 'unsure' });
    const ae = measureMark(e as ShapeMark, { x: 4, y: 4 }).areaUm2!;
    const a0 = measureMark(marks[5] as ShapeMark, { x: 4, y: 4 }).areaUm2!;
    expect(Math.abs(ae - a0) / a0).toBeLessThan(5e-4);
  });

  it('points of another class are read as Counted, and said', async () => {
    const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [5, 5] }, properties: { classification: { name: 'Tumor' } } }] };
    const read = await readOverlayFile({ kind: 'file', bytes: new TextEncoder().encode(JSON.stringify(fc)), name: 'x.geojson', units: 'px', reference: false, slide });
    const back = marksFromFindings(read.findings, 7);
    expect(back.otherClass).toBe(1);
    expect(back.marks).toEqual([{ id: 7, kind: 'point', cls: 'counted', x: 5, y: 5 }]);
  });
});
