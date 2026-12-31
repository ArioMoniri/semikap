/**
 * Cell markers on the GPU (#369): the point items of a vector layer, sorted
 * into a grid of level-0 buckets so a frame draws only the buckets in view,
 * and the maths the WebGL layer (cell-gl.ts) uses to put each point on the
 * screen through the one view transform (view-transform.ts).
 *
 * - {@link bucketPoints} runs in the vector worker: a counting sort of the
 *   points by bucket, row by row, so the buckets of one row of the grid that
 *   are in view are one run of the sorted array.
 * - {@link visibleRuns} gives those runs for a view rectangle, joined where
 *   they meet, so a frame makes at most one draw call per row of buckets.
 * - {@link markerUniforms} splits the view transform about a point near the
 *   view so the GPU's 32-bit floats keep sub-pixel precision on a slide of
 *   hundreds of thousands of pixels.
 *
 * Pure: no DOM, no WebGL.
 */
import type { BoxGridParts } from '../geometry/grid';
import type { Affine } from './view-transform';
import { applyAffine } from './view-transform';
import { ShapeIndex, type PackedShapes, type Rect } from './vector-layer';

/** Layers with more point items than this are drawn on the GPU where WebGL2 is available. */
export const GPU_POINTS_ABOVE = 20_000;
/** The grid is at most this many buckets along each axis. */
const GRID = 64;
/**
 * With more points in view than one per this many CSS pixels of the viewer,
 * markers are drawn as dots: one GPU vertex each instead of a marker's four,
 * so the GPU's work stays bounded when the whole slide is in view.
 */
export const DOT_AREA_PX = 64;

/** A layer's bucket grid without its points: enough to count the points in a view. */
export type BucketCounts = Pick<BucketedPoints, 'ox' | 'oy' | 'cellW' | 'cellH' | 'cols' | 'rows' | 'start'>;

/** A copy of the bucket grid, kept when the points themselves are handed to the worker. */
export function bucketCounts(g: BucketedPoints): BucketCounts {
  return { ox: g.ox, oy: g.oy, cellW: g.cellW, cellH: g.cellH, cols: g.cols, rows: g.rows, start: g.start.slice() };
}

/** A layer's points in bucket order. */
export interface BucketedPoints {
  /** x, y per point in level-0 pixels, sorted by bucket (row by row). */
  xy: Float32Array;
  /** Class index per point (same order as `xy`), or null when the layer has one class. */
  classes: Uint8Array | null;
  /** Grid origin and bucket size, level-0 pixels. */
  ox: number;
  oy: number;
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  /** Bucket b holds points start[b] .. start[b + 1]; length cols × rows + 1. */
  start: Uint32Array;
}

/**
 * Sort points (x, y pairs, level-0 pixels) into a grid of at most
 * {@link GRID} × {@link GRID} buckets over their extent. Points keep their
 * order inside a bucket. `classes`, when given, is reordered with them.
 */
export function bucketPoints(points: Float32Array, classes: Uint8Array | null = null): BucketedPoints {
  const n = points.length >> 1;
  if (classes && classes.length !== n) throw new Error(`${classes.length} classes were given for ${n} points.`);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const x = points[2 * i]!;
    const y = points[2 * i + 1]!;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (n === 0) [x0, y0, x1, y1] = [0, 0, 1, 1];
  const cols = n === 0 ? 1 : GRID;
  const rows = n === 0 ? 1 : GRID;
  // A little wider than the extent, so the last point falls in the last bucket.
  const cellW = Math.max(x1 - x0, 1) / cols + 1e-6;
  const cellH = Math.max(y1 - y0, 1) / rows + 1e-6;
  const bucketOf = new Uint32Array(n);
  const start = new Uint32Array(cols * rows + 1);
  for (let i = 0; i < n; i++) {
    const c = Math.min(cols - 1, Math.floor((points[2 * i]! - x0) / cellW));
    const r = Math.min(rows - 1, Math.floor((points[2 * i + 1]! - y0) / cellH));
    const b = r * cols + c;
    bucketOf[i] = b;
    start[b + 1]!++;
  }
  for (let b = 0; b < cols * rows; b++) start[b + 1]! += start[b]!;
  const next = start.slice(0, cols * rows);
  const xy = new Float32Array(2 * n);
  const cls = classes ? new Uint8Array(n) : null;
  for (let i = 0; i < n; i++) {
    const at = next[bucketOf[i]!]!++;
    xy[2 * at] = points[2 * i]!;
    xy[2 * at + 1] = points[2 * i + 1]!;
    if (cls) cls[at] = classes![i]!;
  }
  return { xy, classes: cls, ox: x0, oy: y0, cellW, cellH, cols, rows, start };
}

/**
 * The runs of sorted points whose buckets touch a level-0 rectangle, as
 * [first, count] pairs, in order; runs that meet are joined. A point near a
 * bucket's edge can be in view while its bucket's box is not only by the
 * marker's size, so callers grow the rectangle by it (viewRect's margin).
 */
export function visibleRuns(g: BucketedPoints, r: Rect): Uint32Array {
  const c0 = Math.max(0, Math.floor((r.x0 - g.ox) / g.cellW));
  const c1 = Math.min(g.cols - 1, Math.floor((r.x1 - g.ox) / g.cellW));
  const r0 = Math.max(0, Math.floor((r.y0 - g.oy) / g.cellH));
  const r1 = Math.min(g.rows - 1, Math.floor((r.y1 - g.oy) / g.cellH));
  const out: number[] = [];
  if (c0 > c1 || r0 > r1) return new Uint32Array(0);
  for (let row = r0; row <= r1; row++) {
    const a = g.start[row * g.cols + c0]!;
    const b = g.start[row * g.cols + c1 + 1]!;
    if (b <= a) continue;
    const last = out.length - 2;
    if (last >= 0 && out[last]! + out[last + 1]! === a) out[last + 1]! += b - a;
    else out.push(a, b - a);
  }
  return Uint32Array.from(out);
}

/**
 * About how many points are in a level-0 rectangle: each bucket's count,
 * times the share of the bucket's area inside it. For the level of detail;
 * the runs drawn hold the whole buckets.
 */
export function pointsInView(g: BucketCounts, r: Rect): number {
  const c0 = Math.max(0, Math.floor((r.x0 - g.ox) / g.cellW));
  const c1 = Math.min(g.cols - 1, Math.floor((r.x1 - g.ox) / g.cellW));
  const r0 = Math.max(0, Math.floor((r.y0 - g.oy) / g.cellH));
  const r1 = Math.min(g.rows - 1, Math.floor((r.y1 - g.oy) / g.cellH));
  let n = 0;
  for (let row = r0; row <= r1; row++) {
    const by0 = g.oy + row * g.cellH;
    const fy = Math.max(0, Math.min(r.y1, by0 + g.cellH) - Math.max(r.y0, by0)) / g.cellH;
    for (let col = c0; col <= c1; col++) {
      const b = row * g.cols + col;
      const count = g.start[b + 1]! - g.start[b]!;
      if (count === 0) continue;
      const bx0 = g.ox + col * g.cellW;
      const fx = Math.max(0, Math.min(r.x1, bx0 + g.cellW) - Math.max(r.x0, bx0)) / g.cellW;
      n += count * fx * fy;
    }
  }
  return n;
}

/** Points in a set of runs. */
export function runTotal(runs: Uint32Array): number {
  let n = 0;
  for (let i = 1; i < runs.length; i += 2) n += runs[i]!;
  return n;
}

/**
 * With more points in view than this, they are drawn from the layer's count
 * texture ({@link countPyramid}): one quad, whatever the number of cells, so
 * the GPU's work per frame is bounded as well as the main thread's. A
 * software GPU (as on a test runner) takes most of a second to draw a
 * million dots.
 */
export const DOTS_UP_TO = 100_000;

/** How the points in view are drawn. */
export type CellLod = 'markers' | 'dots' | 'counts';

/**
 * Markers while there is at most one point per {@link DOT_AREA_PX} CSS
 * pixels of the view, dots up to {@link DOTS_UP_TO} points, counts beyond.
 */
export function cellLod(visible: number, width: number, height: number): CellLod {
  if (visible <= (width * height) / DOT_AREA_PX) return 'markers';
  return visible <= DOTS_UP_TO ? 'dots' : 'counts';
}

/** Bins along the long edge of a count pyramid's first level. */
const COUNT_BINS = 2048;

/** Points per level-0 bin, then per 2 × 2 bins of the level below, … (saturating at 255). */
export interface CountPyramid {
  /** Level-0 pixel of the first bin's top-left corner. */
  ox: number;
  oy: number;
  /** Size of a first-level bin, level-0 pixels (the same along both axes). */
  bin: number;
  levels: { width: number; height: number; counts: Uint8Array }[];
}

/**
 * The count pyramid of the points: at most {@link COUNT_BINS} bins along
 * the long edge of their extent, then halved to 1 × 1. Each bin holds the
 * points in it, at most 255. Drawn mipmapped, each screen pixel reads the
 * level whose bins are about its size, so a cell is never lost between
 * samples.
 */
export function countPyramid(g: BucketedPoints): CountPyramid {
  const n = g.xy.length >> 1;
  const w0 = g.cellW * g.cols;
  const h0 = g.cellH * g.rows;
  const bin = Math.max(w0, h0) / COUNT_BINS;
  let width = Math.max(1, Math.ceil(w0 / bin));
  let height = Math.max(1, Math.ceil(h0 / bin));
  let counts = new Uint8Array(width * height);
  for (let i = 0; i < n; i++) {
    const c = Math.min(width - 1, Math.floor((g.xy[2 * i]! - g.ox) / bin));
    const r = Math.min(height - 1, Math.floor((g.xy[2 * i + 1]! - g.oy) / bin));
    const k = r * width + c;
    if (counts[k]! < 255) counts[k]!++;
  }
  const levels = [{ width, height, counts }];
  while (width > 1 || height > 1) {
    const nw = Math.max(1, Math.ceil(width / 2));
    const nh = Math.max(1, Math.ceil(height / 2));
    const next = new Uint8Array(nw * nh);
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const k = (r >> 1) * nw + (c >> 1);
        next[k] = Math.min(255, next[k]! + counts[r * width + c]!);
      }
    }
    [width, height, counts] = [nw, nh, next];
    levels.push({ width, height, counts });
  }
  return { ox: g.ox, oy: g.oy, bin, levels };
}

/** What the vertex shader needs to place a point: see {@link markerUniforms}. */
export interface MarkerUniforms {
  /** A level-0 point near the view, as a 32-bit float. */
  origin: [number, number];
  /** Where `origin` is on screen, CSS pixels. */
  originScreen: [number, number];
  /** The linear part of the view transform, column-major 2 × 2 (a, b, c, d). */
  linear: [number, number, number, number];
}

/**
 * The view transform as the shader applies it:
 * screen = linear · (p − origin) + originScreen, with `origin` the level-0
 * point under the view centre rounded to a 32-bit float. p − origin is then
 * small and exact in 32 bits, so a point is placed to well under a tenth of
 * a screen pixel even zoomed in far on a slide 200 000 pixels across, where
 * a · p + e in 32 bits is off by a large part of a pixel and jumps as the
 * view pans.
 */
export function markerUniforms(m: Affine, centre: [number, number]): MarkerUniforms {
  const ox = Math.fround(centre[0]);
  const oy = Math.fround(centre[1]);
  const [sx, sy] = applyAffine(m, ox, oy);
  return { origin: [ox, oy], originScreen: [sx, sy], linear: [m.a, m.b, m.c, m.d] };
}

/** The shader's placement, in 64-bit floats: for tests and the CPU fallback. */
export function placeMarker(u: MarkerUniforms, x: number, y: number): [number, number] {
  const dx = Math.fround(Math.fround(x) - u.origin[0]);
  const dy = Math.fround(Math.fround(y) - u.origin[1]);
  return [u.linear[0] * dx + u.linear[2] * dy + u.originScreen[0], u.linear[1] * dx + u.linear[3] * dy + u.originScreen[1]];
}

/**
 * A layer's boxes and polygons without its points, for the 2D layer to
 * draw while the GPU draws the points. Items keep their order: boxes, then
 * polygons.
 */
function withoutPoints(p: PackedShapes): PackedShapes {
  const nb = p.boxes.length / 4;
  const np = p.points.length / 2;
  const bounds = new Float64Array((nb + p.polygons) * 4);
  bounds.set(p.bounds.subarray(0, 4 * nb), 0);
  bounds.set(p.bounds.subarray(4 * (nb + np), 4 * p.count), 4 * nb);
  return { ...p, count: nb + p.polygons, points: new Float32Array(0), bounds };
}

/** A layer's points for the GPU, and its other shapes for the 2D layer. */
export interface CellPart {
  points: BucketedPoints;
  counts: CountPyramid;
  rest: { packed: PackedShapes; grid: BoxGridParts };
}

/** The GPU part of a layer with more than {@link GPU_POINTS_ABOVE} points, or null. */
export function cellPart(p: PackedShapes): CellPart | null {
  if (p.points.length / 2 <= GPU_POINTS_ABOVE) return null;
  const packed = withoutPoints(p);
  const points = bucketPoints(p.points);
  return { points, counts: countPyramid(points), rest: { packed, grid: new ShapeIndex(packed).parts() } };
}

/** The transferable buffers of a cell part. */
export function cellTransfer(c: CellPart): ArrayBuffer[] {
  const g = c.rest.grid;
  const p = c.rest.packed;
  return [c.points.xy, c.points.start, c.points.classes, ...c.counts.levels.map((l) => l.counts), p.points, p.bounds, g.start, g.items, g.big, g.boxes]
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .map((a) => a.buffer as ArrayBuffer);
}
