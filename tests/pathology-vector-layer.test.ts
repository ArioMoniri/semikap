/**
 * The pathology vector layer (#258, slice V2): reference and product shapes
 * drawn over the slide through the one view transform of PV1 (#287).
 *
 * The coordinate maps are checked against hand-worked numbers:
 * - µm → level-0 pixels with square and with non-square pixels (4 × 8 µm);
 * - level-0 → screen at every quarter turn, mirrored and not;
 * - the level-0 rectangle on screen (what is culled) when turned or mirrored.
 * Then culling through the grid against a test of every shape, the level of
 * detail (dots, density cells), and what the packer refuses.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Finding, ImageRef, Shape } from '../src/lib/geometry/types';
import { ORIENTATIONS, applyAffine, composeAffine, invertAffine, viewTransform, type Orientation, type ViewGeometry } from '../src/lib/pathology/view-transform';
import {
  DENSITY_ABOVE,
  DOT_BELOW_PX,
  ShapeDraw,
  ShapeIndex,
  drawShapes,
  level0ToMicrons,
  micronsToLevel0,
  packFindings,
  paddedRegion,
  scaleGeoJson,
  viewRect,
  type PathSink,
} from '../src/lib/pathology/vector-layer';
import { loadVectorLayer } from '../src/lib/pathology/vector-load';

const SLIDE: Extract<ImageRef, { kind: 'slide-level0' }> = {
  kind: 'slide-level0',
  slideKey: 'slide-a',
  dims: [2560, 1024],
  mppX: 4,
  mppY: 4,
  mppSource: 'sidecar',
  reader: 'tamias',
};

let n = 0;
const finding = (shape: Shape, image: ImageRef = SLIDE): Finding => ({
  id: `f${n++}`,
  image,
  shape,
  product: 'reference',
  version: '',
  source: { format: 'geojson', fileSha256: 'a'.repeat(64), index: n },
});
const ring = (...xy: number[]) => new Float32Array(xy);

/** A sink that records what was drawn, in screen pixels. */
class Recorder implements PathSink {
  ops: (['M' | 'L', number, number] | ['Z'] | ['R', number, number, number, number] | ['A', number, number, number])[] = [];
  moveTo(x: number, y: number) {
    this.ops.push(['M', x, y]);
  }
  lineTo(x: number, y: number) {
    this.ops.push(['L', x, y]);
  }
  closePath() {
    this.ops.push(['Z']);
  }
  rect(x: number, y: number, w: number, h: number) {
    this.ops.push(['R', x, y, w, h]);
  }
  arc(x: number, y: number, r: number) {
    this.ops.push(['A', x, y, r]);
  }
  /** Every vertex drawn, rounded to 1e-6. */
  get vertices(): [number, number][] {
    return this.ops.flatMap((o) => (o[0] === 'M' || o[0] === 'L' ? [[r6(o[1]), r6(o[2])] as [number, number]] : []));
  }
}
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

// A 1000 × 600 viewer showing the slide at 0.5 CSS px per level-0 pixel,
// level-0 (0, 0) at (100, 50), turning about the viewer centre (500, 300)
// and mirroring about x = 500.
const GEOM: ViewGeometry = { scale: 0.5, originX: 100, originY: 50, pivotX: 500, pivotY: 300, mirrorX: 500 };
const o = (rotation: Orientation['rotation'], mirrored = false): Orientation => ({ rotation, mirrored });

describe('µm and level-0 pixels', () => {
  it('divides by the mpp of each axis (square pixels)', () => {
    expect(micronsToLevel0(400, 80, { x: 4, y: 4 })).toEqual([100, 20]);
    expect(level0ToMicrons(100, 20, { x: 4, y: 4 })).toEqual([400, 80]);
  });

  it('divides x by mppX and y by mppY when the pixels are not square (4 × 8 µm)', () => {
    // 400 µm across is 100 px at 4 µm/px; 400 µm down is 50 px at 8 µm/px.
    expect(micronsToLevel0(400, 400, { x: 4, y: 8 })).toEqual([100, 50]);
    expect(level0ToMicrons(100, 50, { x: 4, y: 8 })).toEqual([400, 400]);
  });

  it('refuses an mpp that is missing or not positive', () => {
    expect(() => micronsToLevel0(1, 1, { x: 0, y: 4 })).toThrow(/µm per pixel/);
    expect(() => micronsToLevel0(1, 1, { x: 4, y: Number.NaN })).toThrow(/µm per pixel/);
  });

  it('scales every GeoJSON coordinate by axis and leaves the input alone', () => {
    const raw = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [400, 800] }, properties: { score: 0.5 } },
        { type: 'Feature', geometry: { type: 'MultiPoint', coordinates: [[4, 8], [8, 16]] } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [40, 0], [40, 80], [0, 0]]] } },
        { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [4, 0], [4, 8], [0, 0]]]] } },
      ],
    };
    const before = JSON.stringify(raw);
    const out = scaleGeoJson(raw, 1 / 4, 1 / 8) as typeof raw;
    expect(JSON.stringify(raw)).toBe(before);
    expect(out.features[0]!.geometry.coordinates).toEqual([100, 100]);
    expect(out.features[0]!.properties).toEqual({ score: 0.5 });
    expect(out.features[1]!.geometry.coordinates).toEqual([[1, 1], [2, 2]]);
    expect(out.features[2]!.geometry.coordinates).toEqual([[[0, 0], [10, 0], [10, 10], [0, 0]]]);
    expect(out.features[3]!.geometry.coordinates).toEqual([[[[0, 0], [1, 0], [1, 1], [0, 0]]]]);
  });
});

describe('level-0 pixel → screen, through the view transform', () => {
  // Level-0 (200, 100) lands unturned at (100 + 0.5·200, 50 + 0.5·100) =
  // (200, 100), which is (−300, −200) from the pivot (500, 300). The view is
  // mirrored first (dx ↦ −dx), then turned clockwise on a y-down screen, a
  // quarter turn mapping (dx, dy) to (−dy, dx). Worked by hand:
  const rule: Record<string, [number, number]> = {
    'upright': [-300, -200],
    'turned 90': [200, -300],
    'turned 180': [300, 200],
    'turned 270': [-200, 300],
    'mirrored': [300, -200],
    'turned 90, mirrored': [200, 300],
    'turned 180, mirrored': [-300, 200],
    'turned 270, mirrored': [-200, -300],
  };
  const name = (v: Orientation) => (v.rotation === 0 ? (v.mirrored ? 'mirrored' : 'upright') : `turned ${v.rotation}${v.mirrored ? ', mirrored' : ''}`);

  for (const v of ORIENTATIONS) {
    it(`puts a polygon vertex where it should be: ${name(v)}`, () => {
      const [dx, dy] = rule[name(v)]!;
      const want: [number, number] = [500 + dx, 300 + dy];
      const m = viewTransform(GEOM, v);
      const packed = packFindings([finding({ kind: 'polygon', rings: [ring(200, 100, 600, 100, 600, 500)] })], SLIDE);
      const rec = new Recorder();
      drawShapes({ stroke: rec, fill: new Recorder(), marker: rec }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
      expect(rec.vertices[0]).toEqual(want);
      // And it is the same point the shared map gives.
      expect(rec.vertices[0]).toEqual(applyAffine(m, 200, 100).map(r6));
    });
  }

  it('keeps a box registered at every view: its four corners land where the map puts them', () => {
    for (const v of ORIENTATIONS) {
      const m = viewTransform(GEOM, v);
      const packed = packFindings([finding({ kind: 'box2d', x0: 200, y0: 100, x1: 600, y1: 300 })], SLIDE);
      const rec = new Recorder();
      drawShapes({ stroke: rec, fill: new Recorder(), marker: rec }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
      const want = [
        [200, 100],
        [600, 100],
        [600, 300],
        [200, 300],
      ].map(([x, y]) => applyAffine(m, x!, y!).map(r6));
      expect(rec.vertices).toEqual(want);
    }
  });

  it('draws a point given in µm on non-square pixels at its level-0 pixel, at every view', () => {
    // A slide of 4 × 8 µm pixels; a point 800 µm right and 800 µm down is level-0 (200, 100).
    const aniso = { ...SLIDE, mppX: 4, mppY: 8 };
    const [x, y] = micronsToLevel0(800, 800, { x: aniso.mppX, y: aniso.mppY });
    expect([x, y]).toEqual([200, 100]);
    for (const v of ORIENTATIONS) {
      const m = viewTransform(GEOM, v);
      const packed = packFindings([finding({ kind: 'point', x, y }, aniso)], aniso);
      const rec = new Recorder();
      drawShapes({ stroke: rec, fill: new Recorder(), marker: rec }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
      const arc = rec.ops.find((op) => op[0] === 'A')!;
      const [dx, dy] = rule[name(v)]!;
      expect([r6(arc[1] as number), r6(arc[2] as number)]).toEqual([500 + dx, 300 + dy]);
    }
  });
});

describe('the level-0 rectangle on screen', () => {
  it('is the slide region under the viewer, upright', () => {
    // Screen (0, 0) is level-0 (−200, −100); screen (1000, 600) is (1800, 1100).
    expect(viewRect(viewTransform(GEOM, o(0)), 1000, 600, 0)).toEqual({ x0: -200, y0: -100, x1: 1800, y1: 1100 });
  });

  it('swaps width and height when turned a quarter, and is unchanged by a mirror', () => {
    // The centre (500, 300) is level-0 (800, 500) in every view; turned 90°
    // the 1000 × 600 viewer covers 1200 × 2000 level-0 pixels around it.
    const r90 = viewRect(viewTransform(GEOM, o(90)), 1000, 600, 0);
    expect(r90).toEqual({ x0: 200, y0: -500, x1: 1400, y1: 1500 });
    expect(viewRect(viewTransform(GEOM, o(90, true)), 1000, 600, 0)).toEqual(r90);
    expect(viewRect(viewTransform(GEOM, o(0, true)), 1000, 600, 0)).toEqual({ x0: -200, y0: -100, x1: 1800, y1: 1100 });
  });

  it('grows by the margin, given in screen pixels', () => {
    // 10 screen px are 20 level-0 px at 0.5 px per pixel.
    expect(viewRect(viewTransform(GEOM, o(0)), 1000, 600, 10)).toEqual({ x0: -220, y0: -120, x1: 1820, y1: 1120 });
  });
});

describe('culling', () => {
  // A seeded generator, so the test is the same every run.
  let seed = 258;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

  it('finds exactly the shapes a test of every shape finds', () => {
    const fs: Finding[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = rnd() * 2400;
      const y = rnd() * 900;
      const k = i % 3;
      if (k === 0) fs.push(finding({ kind: 'point', x, y }));
      else if (k === 1) fs.push(finding({ kind: 'box2d', x0: x, y0: y, x1: x + rnd() * 100 + 1, y1: y + rnd() * 100 + 1 }));
      else fs.push(finding({ kind: 'polygon', rings: [ring(x, y, x + 40, y + 5, x + 20, y + 60)] }));
    }
    fs.push(finding({ kind: 'polygon', rings: [ring(0, 0, 2559, 0, 2559, 1023, 0, 1023)] }));
    const packed = packFindings(fs, SLIDE);
    const index = new ShapeIndex(packed);
    for (let q = 0; q < 200; q++) {
      const x0 = rnd() * 2600 - 20;
      const y0 = rnd() * 1000 - 20;
      const r = { x0, y0, x1: x0 + rnd() * 500, y1: y0 + rnd() * 300 };
      const got: number[] = [];
      index.query(r, (k) => got.push(k));
      const want: number[] = [];
      for (let k = 0; k < packed.count; k++) {
        const b = packed.bounds;
        if (b[4 * k]! <= r.x1 && r.x0 <= b[4 * k + 2]! && b[4 * k + 1]! <= r.y1 && r.y0 <= b[4 * k + 3]!) want.push(k);
      }
      expect(got.sort((a, b) => a - b)).toEqual(want);
    }
  });

  it('draws nothing for shapes off screen', () => {
    const packed = packFindings([finding({ kind: 'box2d', x0: 2400, y0: 900, x1: 2500, y1: 1000 })], SLIDE);
    // Zoomed in on the top-left corner: level-0 0..1000 × 0..600 at 1 px per pixel.
    const m = viewTransform({ scale: 1, originX: 0, originY: 0, pivotX: 500, pivotY: 300, mirrorX: 500 }, o(0));
    const rec = new Recorder();
    const stats = drawShapes({ stroke: rec, fill: new Recorder(), marker: rec }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
    expect(rec.ops).toEqual([]);
    expect(stats.visible).toBe(0);
  });
});

describe('level of detail', () => {
  const m = viewTransform(GEOM, o(0));

  it(`draws a shape under ${DOT_BELOW_PX} screen px as a dot, not an outline`, () => {
    // 4 level-0 px is 2 screen px at this zoom.
    const packed = packFindings([finding({ kind: 'polygon', rings: [ring(200, 100, 204, 100, 204, 104)] })], SLIDE);
    const stroke = new Recorder();
    const fill = new Recorder();
    const stats = drawShapes({ stroke, fill, marker: new Recorder() }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
    expect(stroke.ops).toEqual([]);
    expect(fill.ops).toHaveLength(1);
    expect(fill.ops[0]![0]).toBe('R');
    expect(stats.dots).toBe(1);
  });

  it('drops polygon vertices closer than a screen pixel to the last one drawn, and keeps the first and the last', () => {
    // 200 vertices 0.2 level-0 px apart (0.1 screen px), then a far one.
    const xy: number[] = [];
    for (let i = 0; i < 200; i++) xy.push(200 + i * 0.2, 100);
    xy.push(400, 300);
    const packed = packFindings([finding({ kind: 'polygon', rings: [new Float32Array(xy)] })], SLIDE);
    const stroke = new Recorder();
    drawShapes({ stroke, fill: new Recorder(), marker: new Recorder() }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'circle');
    const v = stroke.vertices;
    expect(v.length).toBeLessThan(30);
    expect(v[0]).toEqual(applyAffine(m, 200, 100).map(r6));
    expect(v[v.length - 1]).toEqual(applyAffine(m, 400, 300).map(r6));
    for (let i = 1; i < v.length - 1; i++) expect(Math.hypot(v[i]![0] - v[i - 1]![0], v[i]![1] - v[i - 1]![1])).toBeGreaterThanOrEqual(1);
  });

  it(`draws density cells, not shapes, once more than ${DENSITY_ABOVE} are on screen`, () => {
    const fs: Finding[] = [];
    for (let i = 0; i < DENSITY_ABOVE + 1; i++) fs.push(finding({ kind: 'point', x: (i % 250) * 2 + 1, y: Math.floor(i / 250) * 2 + 1 }));
    const packed = packFindings(fs, SLIDE);
    const stroke = new Recorder();
    const fill = new Recorder();
    const stats = drawShapes({ stroke, fill, marker: new Recorder() }, packed, new ShapeIndex(packed), m, { width: 1000, height: 600 }, 'square');
    expect(stats.mode).toBe('density');
    expect(stroke.ops).toEqual([]);
    // Fewer cells than shapes: the cost is per screen cell.
    expect(fill.ops.length).toBeGreaterThan(0);
    expect(fill.ops.length).toBeLessThan(DENSITY_ABOVE / 2);
  });
});

describe('packing findings', () => {
  it('keeps boxes, points and polygons (holes too), and counts what it cannot draw', () => {
    const other: ImageRef = { ...SLIDE, slideKey: 'slide-b' };
    const packed = packFindings(
      [
        finding({ kind: 'box2d', x0: 1, y0: 2, x1: 3, y1: 4 }),
        finding({ kind: 'point', x: 5, y: 6 }),
        finding({ kind: 'polygon', rings: [ring(0, 0, 10, 0, 10, 10), ring(2, 2, 4, 2, 4, 4)] }),
        finding({ kind: 'mask', bbox: { kind: 'box2d', x0: 0, y0: 0, x1: 1, y1: 1 }, rle: { size: [1, 1], counts: [0, 1] } }),
        finding({ kind: 'point', x: 1, y: 1 }, other),
        finding({ kind: 'point', x: 1, y: 1 }, { kind: 'image-file', imageKey: 'k', dims: [10, 10] }),
      ],
      SLIDE,
    );
    expect(packed.count).toBe(3);
    expect([packed.boxes.length / 4, packed.points.length / 2, packed.polygons]).toEqual([1, 1, 1]);
    expect(Array.from(packed.ringStart)).toEqual([0, 3, 6]);
    expect(packed.notShown).toEqual({ otherImage: 2, shape: 1 });
  });

  it('refuses shapes made at another resolution than the slide (more than 1 % apart)', () => {
    const at8 = { ...SLIDE, mppY: 8 };
    expect(() => packFindings([finding({ kind: 'point', x: 1, y: 1 }, at8)], SLIDE)).toThrow(/4 × 8 µm per pixel.*4 × 4/);
    // Within 1 %: drawn.
    expect(packFindings([finding({ kind: 'point', x: 1, y: 1 }, { ...SLIDE, mppX: 4.03 })], SLIDE).count).toBe(1);
  });
});

describe('going to a region', () => {
  it('pads the region by a quarter of its size on each side, by default', () => {
    expect(paddedRegion({ x: 100, y: 200, width: 400, height: 80 })).toEqual({ x: 0, y: 180, width: 600, height: 120 });
    expect(paddedRegion({ x: 100, y: 200, width: 400, height: 80 }, 0)).toEqual({ x: 100, y: 200, width: 400, height: 80 });
  });

  it('gives a point a size, so the view does not zoom in without end', () => {
    const r = paddedRegion({ x: 100, y: 100, width: 0, height: 0 }, 0.25, 64);
    expect(r).toEqual({ x: 68, y: 68, width: 64, height: 64 });
  });
});

describe('reading an overlay file for the open slide', () => {
  // G1's GeoJSON fixture on the example colon section (2560 × 1024 px, 4 µm/px).
  const path = 'tests/fixtures/geometry/geojson-colon.geojson';
  const colon = { slideKey: 'open-slide-1', width: 2560, height: 1024, mppX: 4, mppY: 4, mppSource: 'sidecar' as const, format: 'jpg' };

  it('packs the fixture in level-0 pixels, as the reader gives it', async () => {
    const ref = JSON.parse(readFileSync('tests/fixtures/geometry/geojson-colon.ref.json', 'utf8')) as { points: number; regions: { kind: string }[] };
    const l = await loadVectorLayer({ kind: 'file', bytes: readFileSync(path), name: 'x.geojson', units: 'px', reference: true, slide: colon });
    expect(l.packed.points.length / 2).toBe(ref.points);
    // The box-shaped region, and the two rectangular parts of the MultiPolygon, are read as boxes.
    expect(l.packed.boxes.length / 4).toBe(3);
    expect(ref.regions.filter((r) => r.kind === 'box2d')).toHaveLength(1);
    expect(l.packed.polygons).toBeGreaterThanOrEqual(3);
    // The grid comes back built, and finds the box of the fixture (1200, 400)–(1456, 592).
    const index = new ShapeIndex(l.packed, l.grid);
    const hit: number[] = [];
    index.query({ x0: 1300, y0: 500, x1: 1301, y1: 501 }, (k) => hit.push(k));
    expect(hit).toContain(0);
    expect(Array.from(l.packed.boxes.subarray(0, 4))).toEqual([1200, 400, 1456, 592]);
  });

  const scaled = (sx: number, sy: number) => {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return new TextEncoder().encode(JSON.stringify(scaleGeoJson(raw, sx, sy)));
  };

  it('reads the same file written in µm to the same pixels (square pixels)', async () => {
    const px = await loadVectorLayer({ kind: 'file', bytes: readFileSync(path), name: 'x.geojson', units: 'px', reference: true, slide: colon });
    const um = await loadVectorLayer({ kind: 'file', bytes: scaled(4, 4), name: 'x.geojson', units: 'um', reference: true, slide: colon });
    expect(Array.from(um.packed.coords)).toEqual(Array.from(px.packed.coords));
    expect(Array.from(um.packed.points)).toEqual(Array.from(px.packed.points));
  });

  it('reads µm on non-square pixels (4 × 8 µm) with x by mppX and y by mppY', async () => {
    // The same section at 4 × 8 µm per pixel is 2560 × 512 pixels: halve the fixture's y.
    const aniso = { ...colon, height: 512, mppY: 8 };
    const halfY = new TextEncoder().encode(JSON.stringify(scaleGeoJson(JSON.parse(readFileSync(path, 'utf8')), 1, 0.5)));
    const px = await loadVectorLayer({ kind: 'file', bytes: halfY, name: 'x.geojson', units: 'px', reference: true, slide: aniso });
    // In µm: x × 4, and the halved y × 8.
    const um = await loadVectorLayer({ kind: 'file', bytes: scaled(4, 4), name: 'x.geojson', units: 'um', reference: true, slide: aniso });
    expect(Array.from(um.packed.points)).toEqual(Array.from(px.packed.points));
    expect(Array.from(um.packed.boxes)).toEqual(Array.from(px.packed.boxes));
    expect(Array.from(um.packed.boxes.subarray(0, 4))).toEqual([1200, 200, 1456, 296]);
  });

  it('refuses µm without the slide’s resolution, and µm in a box file', async () => {
    await expect(
      loadVectorLayer({ kind: 'file', bytes: readFileSync(path), name: 'x.geojson', units: 'um', reference: true, slide: { ...colon, mppX: null, mppY: null } }),
    ).rejects.toThrow(/µm per pixel/);
    await expect(
      loadVectorLayer({ kind: 'file', bytes: new TextEncoder().encode('# frame units=px order=xywh\nslide,x,y,w,h\na,1,1,2,2\n'), name: 'b.csv', units: 'um', reference: true, slide: colon }),
    ).rejects.toThrow(/GeoJSON files only/);
  });
});

// UI test round 2, finding 6: every overlay read in pixels on a slide with no
// known µm per pixel got "…no µm per pixel is outside 0.05 to 20 µm per pixel.
// Enter the slide's µm per pixel in the slide list…". Pixel coordinates do not
// need the resolution, and there is no slide list on that screen.
describe('the slide’s resolution, for overlays', () => {
  const path = 'tests/fixtures/geometry/geojson-colon.geojson';
  const unknown = { slideKey: 'open-slide-1', width: 2560, height: 1024, mppX: null, mppY: null, mppSource: 'manual' as const, format: 'jpg' };

  it('says nothing about it for a file in pixels', async () => {
    const l = await loadVectorLayer({ kind: 'file', bytes: readFileSync(path), name: 'x.geojson', units: 'px', reference: true, slide: unknown });
    expect(l.packed.count).toBeGreaterThan(0);
    expect(l.issues.map((i) => i.text).join('\n')).not.toMatch(/µm|resolution|mpp/i);
  });

  it('for a file in µm, says what to do on this screen', async () => {
    await expect(loadVectorLayer({ kind: 'file', bytes: readFileSync(path), name: 'x.geojson', units: 'um', reference: true, slide: unknown })).rejects.toThrow(
      'Coordinates in µm need the slide’s µm per pixel, which is not known. Enter it in Run › Resolution, or read the file in pixels.',
    );
  });

  it('is worded plainly where it matters (a µm rule on a slide whose resolution is not known)', async () => {
    const { readGeoJson } = await import('../src/lib/geometry/geojson');
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const base = { file: 'The file', pseudonymise: async (_k: 'case' | 'image', r: string) => r, product: 'reference', version: '', fileSha256: 'a'.repeat(64), fileName: 'x' };
    const slide = { slideKey: 's', dims: [2560, 1024] as const, mppSource: 'manual' as const, format: 'jpg' };
    const none = await readGeoJson(raw, { ...base, slide: { ...slide, mppX: Number.NaN, mppY: Number.NaN }, plan: { toleranceUnit: 'um' } });
    const i = none.issues.find((x) => x.code === 'mpp-implausible')!;
    expect(i.message).toBe('the slide’s resolution is not known (no µm per pixel). A tolerance in µm cannot be used.');
    const dpi = await readGeoJson(raw, { ...base, slide: { ...slide, mppX: 25400 / 72, mppY: 25400 / 72 } });
    expect(dpi.issues.find((x) => x.code === 'mpp-implausible')!.message).toBe(
      'the slide’s resolution, 352.778 × 352.778 µm per pixel, is outside the 0.05 to 20 µm per pixel slide scanners give (a 72 or 96 dpi placeholder).',
    );
  });
});

describe('drawing in steps', () => {
  const m = viewTransform(GEOM, o(0));
  const view = { width: 1000, height: 600 };
  const many = (n: number) => {
    const fs: Finding[] = [];
    for (let i = 0; i < n; i++) {
      const x = (i % 200) * 8 + 4;
      const y = Math.floor(i / 200) * 8 + 4;
      const k = i % 3;
      if (k === 0) fs.push(finding({ kind: 'point', x, y }));
      else if (k === 1) fs.push(finding({ kind: 'box2d', x0: x, y0: y, x1: x + 6, y1: y + 6 }));
      else fs.push(finding({ kind: 'polygon', rings: [ring(x, y, x + 7, y, x + 7, y + 7, x, y + 7)] }));
    }
    return packFindings(fs, SLIDE);
  };

  for (const [label, n] of [
    ['outlines', 2_000],
    ['density cells', DENSITY_ABOVE + 500],
  ] as const) {
    it(`draws exactly what one pass draws, a little at a time (${label})`, () => {
      const packed = many(n);
      const index = new ShapeIndex(packed);
      const once = { stroke: new Recorder(), fill: new Recorder(), marker: new Recorder() };
      const all = drawShapes(once, packed, index, m, view, 'square');
      const parts = { stroke: new Recorder(), fill: new Recorder(), marker: new Recorder() };
      const d = new ShapeDraw(packed, index, m, view, 'square');
      let steps = 0;
      // A budget that runs out at every check: one batch per step.
      while (!d.step(parts, () => false)) steps++;
      expect(d.mode).toBe(all.mode);
      expect(steps).toBeGreaterThan(5);
      expect(d.done).toBe(true);
      expect(parts.stroke.ops).toEqual(once.stroke.ops);
      expect(parts.fill.ops).toEqual(once.fill.ops);
      expect(parts.marker.ops).toEqual(once.marker.ops);
      expect(d.stats()).toEqual(all);
    });
  }

  it('culls a large layer by a scan in batches, to the same shapes the grid finds', () => {
    const packed = many(DENSITY_ABOVE + 500);
    const index = new ShapeIndex(packed);
    // A view over part of the layer, but more than a quarter of it.
    const zoomed = viewTransform({ ...GEOM, scale: 1, originX: -200 }, o(90, true));
    const d = new ShapeDraw(packed, index, zoomed, view, 'square');
    let steps = 0;
    while (!d.step({ stroke: new Recorder(), fill: new Recorder(), marker: new Recorder() }, () => false)) steps++;
    expect(steps).toBeGreaterThan(3);
    const grid = Array.from(index.visible(viewRect(zoomed, view.width, view.height, 6))).sort((a, b) => a - b);
    expect(Array.from(d.visible)).toEqual(grid);
    expect(grid.length).toBeGreaterThan(0);
    expect(grid.length).toBeLessThan(packed.count);
  });

  it('keeps its own list of shapes when the index is asked again', () => {
    const packed = many(600);
    const index = new ShapeIndex(packed);
    const d = new ShapeDraw(packed, index, m, view, 'circle');
    d.step({ stroke: new Recorder(), fill: new Recorder(), marker: new Recorder() }, () => true);
    const before = Array.from(d.visible);
    index.visible({ x0: 0, y0: 0, x1: 10, y1: 10 });
    expect(Array.from(d.visible)).toEqual(before);
  });
});

describe('blitting a layer drawn for another view', () => {
  it('maps the old screen to the new one exactly, for every turn and mirror, and zoom', () => {
    // A layer drawn upright at 0.5 px per pixel, shown at another view: the blit
    // through m ∘ old⁻¹ puts every drawn pixel where the new view puts its slide pixel.
    const old = viewTransform(GEOM, o(0));
    for (const v of ORIENTATIONS) {
      const now = viewTransform({ ...GEOM, scale: 0.8, originX: -40 }, v);
      const d = composeAffine(now, invertAffine(old));
      for (const [x, y] of [
        [200, 100],
        [2559, 0],
        [1300, 777],
      ] as const) {
        const [ox, oy] = applyAffine(old, x, y);
        const got = applyAffine(d, ox, oy);
        const want = applyAffine(now, x, y);
        expect(got[0]).toBeCloseTo(want[0], 9);
        expect(got[1]).toBeCloseTo(want[1], 9);
      }
    }
  });
});
