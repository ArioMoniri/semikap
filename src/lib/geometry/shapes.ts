/**
 * Shape helpers the importers and the validator need (#258, slice G1):
 * polygon area and validity, pixel-centre rasterisation, COCO run-length
 * masks (both the plain and the compressed string form), bounding boxes
 * and box IoU. All in canonical pixels (types.ts). Pure.
 */
import type { Box2D, Mask, Polygon, Rle, Shape } from './types';

/** Signed area of one flat ring x0, y0, x1, y1, … (not closed); positive when it runs clockwise on screen (y down). */
function ringArea(r: ArrayLike<number>): number {
  let s = 0;
  const n = r.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s += r[2 * i]! * r[2 * j + 1]! - r[2 * j]! * r[2 * i + 1]!;
  }
  return s / 2;
}

/** Area of a polygon in square pixels: the outer ring less its holes. */
export function polygonArea(p: Polygon): number {
  return p.rings.reduce((a, r, i) => a + (i === 0 ? 1 : -1) * Math.abs(ringArea(r)), 0);
}

/** Area of a shape in square pixels (0 for points; a box3d's face). */
export function shapeArea(s: Shape): number {
  switch (s.kind) {
    case 'box2d':
      return (s.x1 - s.x0) * (s.y1 - s.y0);
    case 'polygon':
      return polygonArea(s);
    case 'mask':
      return rleArea(s.rle);
    default:
      return 0;
  }
}

/** The bounding box of a list of flat rings. */
function ringsBox(rings: readonly ArrayLike<number>[]): Box2D {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) {
      x0 = Math.min(x0, r[i]!);
      x1 = Math.max(x1, r[i]!);
      y0 = Math.min(y0, r[i + 1]!);
      y1 = Math.max(y1, r[i + 1]!);
    }
  }
  return { kind: 'box2d', x0, y0, x1, y1 };
}

/** The 2D bounding box of a shape, or null for 3D shapes. */
export function shapeBox(s: Shape): Box2D | null {
  switch (s.kind) {
    case 'box2d':
      return s;
    case 'point':
      return { kind: 'box2d', x0: s.x, y0: s.y, x1: s.x, y1: s.y };
    case 'polygon':
      return ringsBox(s.rings);
    case 'mask':
      return s.bbox;
    default:
      return null;
  }
}

/** Intersection over union of two boxes (0 when either is empty). */
export function boxIou(a: Box2D, b: Box2D): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (!(w > 0 && h > 0)) return 0;
  const i = w * h;
  return i / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - i);
}

/**
 * A ring written as an axis-aligned rectangle (4 corners, in any start and
 * direction), as the box it is, or null. GeoJSON boxes from QuPath look
 * like this.
 */
export function ringAsBox(r: ArrayLike<number>): Box2D | null {
  if (r.length !== 8) return null;
  const xs = new Set([r[0], r[2], r[4], r[6]]);
  const ys = new Set([r[1], r[3], r[5], r[7]]);
  if (xs.size !== 2 || ys.size !== 2) return null;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    if (r[2 * i] !== r[2 * j] && r[2 * i + 1] !== r[2 * j + 1]) return null;
  }
  const b = ringsBox([r]);
  return b.x1 > b.x0 && b.y1 > b.y0 ? b : null;
}

/** Do segments p1p2 and p3p4 cross or touch (beyond a shared end point)? */
function segmentsMeet(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  const on = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.min(px, qx) <= rx && rx <= Math.max(px, qx) && Math.min(py, qy) <= ry && ry <= Math.max(py, qy);
  const o1 = o(ax, ay, bx, by, cx, cy);
  const o2 = o(ax, ay, bx, by, dx, dy);
  const o3 = o(cx, cy, dx, dy, ax, ay);
  const o4 = o(cx, cy, dx, dy, bx, by);
  if (o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return true;
  return (o1 === 0 && on(ax, ay, bx, by, cx, cy)) || (o2 === 0 && on(ax, ay, bx, by, dx, dy)) || (o3 === 0 && on(cx, cy, dx, dy, ax, ay)) || (o4 === 0 && on(cx, cy, dx, dy, bx, by));
}

/**
 * The 1-based index of the first vertex where a ring crosses itself, or 0.
 * Edges that share a vertex are not counted as crossing at that vertex.
 */
export function selfIntersection(r: ArrayLike<number>): number {
  const n = r.length / 2;
  const x = (i: number) => r[2 * (i % n)]!;
  const y = (i: number) => r[2 * (i % n) + 1]!;
  for (let i = 0; i < n; i++) {
    const bx0 = Math.min(x(i), x(i + 1));
    const bx1 = Math.max(x(i), x(i + 1));
    const by0 = Math.min(y(i), y(i + 1));
    const by1 = Math.max(y(i), y(i + 1));
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // the closing edge shares vertex 0
      if (Math.max(x(j), x(j + 1)) < bx0 || Math.min(x(j), x(j + 1)) > bx1 || Math.max(y(j), y(j + 1)) < by0 || Math.min(y(j), y(j + 1)) > by1) continue;
      if (segmentsMeet(x(i), y(i), x(i + 1), y(i + 1), x(j), y(j), x(j + 1), y(j + 1))) return i + 1;
    }
  }
  return 0;
}

/** Is the point inside the rings by the even-odd rule (outer ring and holes)? */
function insideRings(rings: readonly ArrayLike<number>[], px: number, py: number): boolean {
  let inside = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[2 * i]!;
      const yi = r[2 * i + 1]!;
      const xj = r[2 * j]!;
      const yj = r[2 * j + 1]!;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/**
 * Rasterise polygons (each a list of rings: outer, then holes) into a mask
 * cropped to their pixel-aligned bounding box. A pixel is in when its
 * centre is inside any of the polygons (their union).
 */
export function rasterisePolygons(polys: readonly (readonly ArrayLike<number>[])[]): Mask {
  const b = ringsBox(polys.flat());
  const x0 = Math.floor(b.x0);
  const y0 = Math.floor(b.y0);
  const w = Math.max(1, Math.ceil(b.x1) - x0);
  const h = Math.max(1, Math.ceil(b.y1) - y0);
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (polys.some((p) => insideRings(p, x0 + x + 0.5, y0 + y + 0.5))) m[y * w + x] = 1;
    }
  }
  return cropMask(m, w, h, x0, y0);
}

/** COCO run lengths (column-major, first run of 0) of a row-major w × h 0/1 mask. */
export function encodeRle(mask: ArrayLike<number>, w: number, h: number): number[] {
  const counts: number[] = [];
  let cur = 0;
  let n = 0;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const v = mask[y * w + x] ? 1 : 0;
      if (v !== cur) {
        counts.push(n);
        cur = v;
        n = 0;
      }
      n++;
    }
  }
  counts.push(n);
  return counts;
}

/**
 * Decode COCO's compressed RLE string (pycocotools `rleFrString`): each run
 * is a little-endian base-32 number in characters from "0" (48), 5 bits per
 * character with 0x20 as "more follows" and 0x10 as the sign of the last;
 * from the third run on, it is a difference from the run two before.
 * Throws on a character outside the alphabet.
 */
export function decodeRleString(s: string): number[] {
  const counts: number[] = [];
  let p = 0;
  while (p < s.length) {
    let x = 0;
    let k = 0;
    let more = true;
    while (more) {
      if (p >= s.length) throw new Error('The run-length string ends inside a number.');
      const c = s.charCodeAt(p) - 48;
      if (c < 0 || c > 63) throw new Error('The run-length string has a character outside its alphabet.');
      x |= (c & 0x1f) << (5 * k);
      more = (c & 0x20) !== 0;
      p++;
      k++;
      if (!more && c & 0x10) x |= -1 << (5 * k);
    }
    if (counts.length > 2) x += counts[counts.length - 2]!;
    counts.push(x);
  }
  return counts;
}

/** The plain run lengths of an RLE (decoding the string form). */
function rleCounts(rle: Rle): number[] {
  return typeof rle.counts === 'string' ? decodeRleString(rle.counts) : [...rle.counts];
}

/** Pixels set in an RLE. */
export function rleArea(rle: Rle): number {
  return rleCounts(rle).reduce((a, c, i) => (i % 2 ? a + c : a), 0);
}

/** The row-major 0/1 mask of an RLE, [height, width] = rle.size. Throws when the runs do not add up to the size. */
export function rleToMask(rle: Rle): Uint8Array {
  const [h, w] = rle.size;
  const counts = rleCounts(rle);
  const total = counts.reduce((a, c) => a + c, 0);
  if (total !== w * h || counts.some((c) => !(Number.isInteger(c) && c >= 0))) {
    throw new Error(`The run lengths cover ${total} pixels, but the mask is ${w} × ${h} = ${w * h}.`);
  }
  const out = new Uint8Array(w * h);
  let p = 0;
  counts.forEach((len, k) => {
    if (k % 2 === 1) for (let q = p; q < p + len; q++) out[(q % h) * w + Math.floor(q / h)] = 1;
    p += len;
  });
  return out;
}

/**
 * Crop a row-major w × h mask, whose top-left cell is pixel (ox, oy), to the
 * pixels set: the Mask shape of types.ts (bbox pixel-aligned, RLE of the
 * crop). An empty mask gives a 0 × 0 crop at the origin.
 */
export function cropMask(m: ArrayLike<number>, w: number, h: number, ox = 0, oy = 0): Mask {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return { kind: 'mask', bbox: { kind: 'box2d', x0: ox, y0: oy, x1: ox, y1: oy }, rle: { size: [0, 0], counts: [0] } };
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const crop = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = m[(y0 + y) * w + x0 + x] ? 1 : 0;
  return {
    kind: 'mask',
    bbox: { kind: 'box2d', x0: ox + x0, y0: oy + y0, x1: ox + x1 + 1, y1: oy + y1 + 1 },
    rle: { size: [ch, cw], counts: encodeRle(crop, cw, ch) },
  };
}
