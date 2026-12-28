/**
 * The outline of an instance mask, for drawing it (#258, slice V1): the
 * boundary between set and unset pixels, as closed rings on the pixel edges.
 * Coordinates are canonical pixels (types.ts): the mask's top-left cell is
 * pixel (bbox.x0, bbox.y0) and covers [x0, x0 + 1) × [y0, y0 + 1), so a
 * single set pixel's ring is its four corners. Pure.
 */
import { rleToMask } from './shapes';
import type { Mask } from './types';

/** Edge directions: right, down, left, up (y runs down). */
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

/**
 * Rings around the set pixels of a mask, each a flat x0, y0, x1, y1, … list,
 * not closed, with no collinear vertices. Outer boundaries run clockwise on
 * screen and holes anticlockwise. Pixels that touch only at a corner are
 * outlined apart (4-connected regions). An empty mask has no rings.
 */
export function maskOutline(mask: Mask): Float32Array[] {
  const [h, w] = mask.rle.size;
  if (!w || !h) return [];
  const m = rleToMask(mask.rle);
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
  // Directed boundary edges with the set pixel on their right, keyed by start corner and direction.
  const W = w + 1;
  const edge = new Uint8Array(W * (h + 1) * 4);
  let left = 0;
  const add = (x: number, y: number, d: number) => {
    edge[(y * W + x) * 4 + d] = 1;
    left++;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      if (!on(x, y - 1)) add(x, y, 0); // top: left to right
      if (!on(x + 1, y)) add(x + 1, y, 1); // right: top to bottom
      if (!on(x, y + 1)) add(x + 1, y + 1, 2); // bottom: right to left
      if (!on(x - 1, y)) add(x, y + 1, 3); // left: bottom to top
    }
  }
  const rings: Float32Array[] = [];
  const ox = mask.bbox.x0;
  const oy = mask.bbox.y0;
  for (let start = 0; left > 0 && start < edge.length; start++) {
    if (!edge[start]) continue;
    const pts: number[] = [];
    let at = Math.floor(start / 4);
    let d = start % 4;
    let x = at % W;
    let y = Math.floor(at / W);
    for (;;) {
      edge[at * 4 + d] = 0;
      left--;
      x += DX[d]!;
      y += DY[d]!;
      at = y * W + x;
      // Where two edges leave one corner (pixels touching at a corner), turn right first: the regions stay apart.
      let next = -1;
      for (const turn of [1, 0, 3]) {
        const nd = (d + turn) % 4;
        if (edge[at * 4 + nd]) {
          next = nd;
          break;
        }
      }
      if (next !== d) pts.push(x, y);
      if (next === -1) break;
      d = next;
    }
    // Corners are kept where the boundary turns; the first comes last, as the walk closes on it.
    const ring = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) {
      ring[i] = pts[i]! + ox;
      ring[i + 1] = pts[i + 1]! + oy;
    }
    rings.push(ring);
  }
  return rings;
}
