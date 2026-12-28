/**
 * The pathology vector layer (#258, slice V2): the reference's and the
 * products' boxes, points and polygons, drawn as outlines over the slide.
 *
 * - Shapes are kept in level-0 pixels of the slide (the canonical frame of
 *   geometry/types.ts). A file written in µm is turned into level-0 pixels
 *   once, on reading, with the slide's µm per pixel along each axis, so
 *   non-square pixels are right ({@link micronsToLevel0}).
 * - Every frame, shapes go to the screen through the one view transform of
 *   PV1 (view-transform.ts), the same map the tiles, masks, ruler and cursor
 *   readout use, so the outlines stay on their tissue when the slide is
 *   turned or mirrored.
 * - Only shapes on screen are drawn: a grid index over their level-0 boxes
 *   (geometry/grid.ts) finds them ({@link viewRect}).
 * - Level of detail: a shape under {@link DOT_BELOW_PX} screen pixels is a
 *   dot; polygon vertices closer than a screen pixel to the last one drawn
 *   are skipped; with more than {@link DENSITY_ABOVE} shapes on screen, a
 *   layer is drawn as density cells, so the cost is per screen cell, not
 *   per shape.
 * - Everything is packed in typed arrays, so a worker can read the file,
 *   pack it and build the index, and hand them over without a copy.
 *
 * Pure: no DOM. Drawing goes to a {@link PathSink} (a Path2D in the viewer).
 */
import { BoxGrid, type BoxGridParts } from '../geometry/grid';
import type { Finding, ImageRef } from '../geometry/types';
import { applyAffine, invertAffine, type Affine } from './view-transform';

/** A shape smaller than this on screen, in CSS pixels, is drawn as a dot. */
export const DOT_BELOW_PX = 3;
/** With more shapes than this on screen, a layer is drawn as density cells. */
export const DENSITY_ABOVE = 20_000;
/** Density cell size, CSS pixels. */
const CELL_PX = 4;
/** Point marker radius, CSS pixels. */
const MARKER_RADIUS = 4;

/** The point marker of a layer: another shape per layer, so colour is never the only cue. */
export type Marker = 'circle' | 'square' | 'diamond' | 'triangle';

/** µm per pixel along x and y. */
export interface Mpp {
  x: number;
  y: number;
}

const checkMpp = (mpp: Mpp) => {
  if (!(Number.isFinite(mpp.x) && mpp.x > 0 && Number.isFinite(mpp.y) && mpp.y > 0)) {
    throw new Error('Coordinates in µm need the slide’s µm per pixel. Enter it under Run first.');
  }
};

/** µm from the slide's top-left corner → level-0 pixels: x by mppX, y by mppY. */
export function micronsToLevel0(x: number, y: number, mpp: Mpp): [number, number] {
  checkMpp(mpp);
  return [x / mpp.x, y / mpp.y];
}

/** Level-0 pixels → µm from the slide's top-left corner. */
export function level0ToMicrons(x: number, y: number, mpp: Mpp): [number, number] {
  checkMpp(mpp);
  return [x * mpp.x, y * mpp.y];
}

/**
 * A copy of a GeoJSON file with every coordinate multiplied by `sx` along x
 * and `sy` along y (properties untouched). With sx = 1 / mppX and
 * sy = 1 / mppY it turns a file in µm into level-0 pixels.
 */
export function scaleGeoJson(raw: unknown, sx: number, sy: number): unknown {
  const pos = (c: unknown): unknown =>
    Array.isArray(c) && typeof c[0] === 'number' ? [c[0] * sx, (c[1] as number) * sy, ...c.slice(2)] : Array.isArray(c) ? c.map(pos) : c;
  const geom = (g: unknown): unknown => {
    if (!g || typeof g !== 'object') return g;
    const o = g as { type?: unknown; coordinates?: unknown; geometries?: unknown };
    if (o.type === 'GeometryCollection' && Array.isArray(o.geometries)) return { ...o, geometries: o.geometries.map(geom) };
    return 'coordinates' in o ? { ...o, coordinates: pos(o.coordinates) } : o;
  };
  const feature = (f: unknown): unknown =>
    f && typeof f === 'object' && 'geometry' in f ? { ...(f as object), geometry: geom((f as { geometry: unknown }).geometry) } : f;
  if (Array.isArray(raw)) return raw.map(feature);
  if (raw && typeof raw === 'object' && Array.isArray((raw as { features?: unknown }).features)) {
    return { ...(raw as object), features: (raw as { features: unknown[] }).features.map(feature) };
  }
  return raw;
}

/**
 * One layer's shapes in level-0 pixels, in typed arrays. Items are numbered
 * boxes first, then points, then polygons; `bounds` holds each item's box.
 */
export interface PackedShapes {
  /** Items that can be drawn. */
  count: number;
  /** x0, y0, x1, y1 per box. */
  boxes: Float32Array;
  /** x, y per point. */
  points: Float32Array;
  polygons: number;
  /** Polygon p has rings polyRings[p] .. polyRings[p + 1]. */
  polyRings: Uint32Array;
  /** Ring r has vertices ringStart[r] .. ringStart[r + 1] (vertex numbers, not array positions). */
  ringStart: Uint32Array;
  /** x, y per vertex. */
  coords: Float32Array;
  /** x0, y0, x1, y1 per item. */
  bounds: Float64Array;
  /** Shapes not drawn: on another image, or of a kind this layer does not draw (masks, 3D). */
  notShown: { otherImage: number; shape: number };
}

/** The slide the layer is drawn on, as the viewer knows it. */
export interface SlideTarget {
  slideKey: string;
  mppX: number | null;
  mppY: number | null;
}

const fmt = (v: number) => String(Number(v.toFixed(3)));

/**
 * Pack findings for one slide. Findings on another image, masks and 3D
 * shapes are counted in `notShown`. Throws when the findings were made at
 * a resolution more than 1 % from the slide's (they would not line up).
 */
export function packFindings(findings: readonly Finding[], slide: SlideTarget): PackedShapes {
  const boxes: number[] = [];
  const points: number[] = [];
  const polys: Float32Array[][] = [];
  const notShown = { otherImage: 0, shape: 0 };
  for (const f of findings) {
    const im: ImageRef = f.image;
    if (im.kind !== 'slide-level0' || im.slideKey !== slide.slideKey) {
      notShown.otherImage++;
      continue;
    }
    if (slide.mppX !== null && slide.mppY !== null) {
      const off = (a: number, b: number) => Math.abs(a - b) > 0.01 * b;
      if (off(im.mppX, slide.mppX) || off(im.mppY, slide.mppY)) {
        throw new Error(
          `The shapes were made at ${fmt(im.mppX)} × ${fmt(im.mppY)} µm per pixel, but the slide is ${fmt(slide.mppX)} × ${fmt(slide.mppY)}: they would not line up. Check they belong to this slide.`,
        );
      }
    }
    const s = f.shape;
    if (s.kind === 'box2d') boxes.push(s.x0, s.y0, s.x1, s.y1);
    else if (s.kind === 'point') points.push(s.x, s.y);
    else if (s.kind === 'polygon' && s.rings.length > 0 && s.rings[0]!.length >= 4) polys.push(s.rings);
    else notShown.shape++;
  }
  const nb = boxes.length / 4;
  const np = points.length / 2;
  const count = nb + np + polys.length;
  const bounds = new Float64Array(count * 4);
  for (let k = 0; k < nb; k++) bounds.set(boxes.slice(4 * k, 4 * k + 4), 4 * k);
  for (let k = 0; k < np; k++) bounds.set([points[2 * k]!, points[2 * k + 1]!, points[2 * k]!, points[2 * k + 1]!], 4 * (nb + k));
  let rings = 0;
  let vertices = 0;
  for (const p of polys) {
    rings += p.length;
    for (const r of p) vertices += r.length >> 1;
  }
  const polyRings = new Uint32Array(polys.length + 1);
  const ringStart = new Uint32Array(rings + 1);
  const coords = new Float32Array(vertices * 2);
  let ri = 0;
  let vi = 0;
  polys.forEach((p, i) => {
    polyRings[i] = ri;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of p) {
      ringStart[ri++] = vi;
      coords.set(r.subarray(0, r.length & ~1), vi * 2);
      for (let j = 0; j + 1 < r.length; j += 2) {
        x0 = Math.min(x0, r[j]!);
        x1 = Math.max(x1, r[j]!);
        y0 = Math.min(y0, r[j + 1]!);
        y1 = Math.max(y1, r[j + 1]!);
      }
      vi += r.length >> 1;
    }
    bounds.set([x0, y0, x1, y1], 4 * (nb + np + i));
  });
  polyRings[polys.length] = ri;
  ringStart[rings] = vi;
  return { count, boxes: Float32Array.from(boxes), points: Float32Array.from(points), polygons: polys.length, polyRings, ringStart, coords, bounds, notShown };
}

/** A level-0 rectangle by its corners. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The items of a {@link PackedShapes} whose boxes touch a rectangle, through a grid. */
export class ShapeIndex {
  private readonly grid: BoxGrid;

  constructor(packed: Pick<PackedShapes, 'bounds'>, parts?: BoxGridParts) {
    this.grid = parts ? BoxGrid.fromParts(parts) : new BoxGrid(packed.bounds);
  }

  parts(): BoxGridParts {
    return this.grid.parts();
  }

  query(r: Rect, visit: (k: number) => void): void {
    this.grid.query(r.x0, r.y0, r.x1, r.y1, visit);
  }

  /** One buffer for {@link visible}, kept between frames. */
  private hits: Int32Array | null = null;

  /** The items touching a rectangle, in a view of a buffer reused on the next call. */
  visible(r: Rect): Int32Array {
    const n = this.grid.parts().boxes.length / 4;
    const hits = (this.hits ??= new Int32Array(n));
    let at = 0;
    this.grid.query(r.x0, r.y0, r.x1, r.y1, (k) => {
      hits[at++] = k;
    });
    return hits.subarray(0, at);
  }
}

/** CSS pixels per level-0 pixel of a view transform (the same along both axes). */
const viewScale = (m: Affine): number => Math.hypot(m.a, m.b);

/**
 * The level-0 rectangle under a viewer of `width` × `height` CSS pixels,
 * turned or mirrored as the transform says, grown by `marginPx` screen
 * pixels on every side.
 */
export function viewRect(m: Affine, width: number, height: number, marginPx: number): Rect {
  const inv = invertAffine(m);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [sx, sy] of [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ] as const) {
    const [x, y] = applyAffine(inv, sx, sy);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const pad = marginPx / viewScale(m);
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

/** Where to draw: the methods of a Path2D the layer uses. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
}

export interface DrawStats {
  /** Items whose boxes are on screen. */
  visible: number;
  /** Of those, drawn as dots. */
  dots: number;
  mode: 'outline' | 'density';
}

/**
 * Draw one layer's shapes on screen into three paths: outlines into
 * `stroke` (dashed in the layer's style), point markers into `marker`
 * (solid: their shape is the cue), dots and density cells into `fill`.
 * Coordinates are CSS pixels of the viewer element.
 */
export function drawShapes(
  sink: { stroke: PathSink; fill: PathSink; marker: PathSink },
  packed: PackedShapes,
  index: ShapeIndex,
  m: Affine,
  view: { width: number; height: number },
  marker: Marker,
): DrawStats {
  const { stroke, fill, marker: mark } = sink;
  const scale = viewScale(m);
  const visible = index.visible(viewRect(m, view.width, view.height, MARKER_RADIUS + 2));
  const nb = packed.boxes.length / 4;
  const np = packed.points.length / 2;
  const b = packed.bounds;
  const at = (x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];

  if (visible.length > DENSITY_ABOVE) {
    const cols = Math.ceil(view.width / CELL_PX);
    const rows = Math.ceil(view.height / CELL_PX);
    const cells = new Uint8Array(cols * rows);
    for (const k of visible) {
      const [x, y] = at((b[4 * k]! + b[4 * k + 2]!) / 2, (b[4 * k + 1]! + b[4 * k + 3]!) / 2);
      const cx = Math.floor(x / CELL_PX);
      const cy = Math.floor(y / CELL_PX);
      if (cx >= 0 && cy >= 0 && cx < cols && cy < rows) cells[cy * cols + cx] = 1;
    }
    for (let c = 0; c < cells.length; c++) if (cells[c]) fill.rect((c % cols) * CELL_PX, Math.floor(c / cols) * CELL_PX, CELL_PX, CELL_PX);
    return { visible: visible.length, dots: 0, mode: 'density' };
  }

  let dots = 0;
  const dot = (k: number) => {
    const [x, y] = at((b[4 * k]! + b[4 * k + 2]!) / 2, (b[4 * k + 1]! + b[4 * k + 3]!) / 2);
    fill.rect(x - 1, y - 1, 2, 2);
    dots++;
  };
  const r = MARKER_RADIUS;
  for (const k of visible) {
    const small = Math.max(b[4 * k + 2]! - b[4 * k]!, b[4 * k + 3]! - b[4 * k + 1]!) * scale < DOT_BELOW_PX;
    if (k < nb) {
      if (small) {
        dot(k);
        continue;
      }
      const q = packed.boxes;
      const [x0, y0, x1, y1] = [q[4 * k]!, q[4 * k + 1]!, q[4 * k + 2]!, q[4 * k + 3]!];
      stroke.moveTo(...at(x0, y0));
      stroke.lineTo(...at(x1, y0));
      stroke.lineTo(...at(x1, y1));
      stroke.lineTo(...at(x0, y1));
      stroke.closePath();
    } else if (k < nb + np) {
      const i = k - nb;
      const [x, y] = at(packed.points[2 * i]!, packed.points[2 * i + 1]!);
      if (marker === 'circle') {
        mark.moveTo(x + r, y);
        mark.arc(x, y, r, 0, Math.PI * 2);
      } else if (marker === 'square') {
        mark.moveTo(x - r, y - r);
        mark.lineTo(x + r, y - r);
        mark.lineTo(x + r, y + r);
        mark.lineTo(x - r, y + r);
        mark.closePath();
      } else if (marker === 'diamond') {
        const d = r * 1.3;
        mark.moveTo(x, y - d);
        mark.lineTo(x + d, y);
        mark.lineTo(x, y + d);
        mark.lineTo(x - d, y);
        mark.closePath();
      } else {
        const t = r * 1.3;
        mark.moveTo(x, y - t);
        mark.lineTo(x + t, y + t * 0.75);
        mark.lineTo(x - t, y + t * 0.75);
        mark.closePath();
      }
    } else {
      if (small) {
        dot(k);
        continue;
      }
      const p = k - nb - np;
      const c = packed.coords;
      for (let ring = packed.polyRings[p]!; ring < packed.polyRings[p + 1]!; ring++) {
        const v0 = packed.ringStart[ring]!;
        const v1 = packed.ringStart[ring + 1]!;
        if (v1 - v0 < 2) continue;
        let [lx, ly] = at(c[2 * v0]!, c[2 * v0 + 1]!);
        stroke.moveTo(lx, ly);
        for (let v = v0 + 1; v < v1; v++) {
          const [x, y] = at(c[2 * v]!, c[2 * v + 1]!);
          // Skip a vertex closer than a screen pixel to the last one drawn; never the last.
          if (v < v1 - 1 && Math.abs(x - lx) < 1 && Math.abs(y - ly) < 1 && Math.hypot(x - lx, y - ly) < 1) continue;
          stroke.lineTo(x, y);
          lx = x;
          ly = y;
        }
        stroke.closePath();
      }
    }
  }
  return { visible: visible.length, dots, mode: 'outline' };
}

/** A level-0 rectangle by its corner and size, as the viewer's `goToRegion` takes it. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The region to fit for `goToRegion`: the region grown by `padding` of its
 * size on each side (a quarter by default, so it sits in the middle of the
 * view with a margin), and at least `minSize` level-0 pixels on each axis,
 * so a point or a thin box does not zoom the view in without end.
 */
export function paddedRegion(r: Region, padding = 0.25, minSize = 0): Region {
  const w = Math.max(r.width * (1 + 2 * padding), minSize);
  const h = Math.max(r.height * (1 + 2 * padding), minSize);
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
}
