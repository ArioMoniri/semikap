/**
 * Merging the boxes of overlapping tiles (pathology). A DETR model needs no
 * non-maximum suppression inside one tile, so boxes are only compared across
 * tiles, at the seams: two boxes of the same class from different tiles, each
 * lying (in part) inside the other's tile, are one object when their overlap
 * covers at least `minOverlap` of the smaller box. The box kept is the one not
 * cut by its tile's edge (a tile sees only part of an object lying across its
 * edge), else the higher score. Coordinates: level-0 pixels, xyxy. Pure.
 */
import type { Box2D } from '../geometry/types';

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface MergeBox {
  shape: Box2D;
  labelIndex: number;
  score: number;
}

export interface TileBoxes<B extends MergeBox> {
  /** The tile's footprint, level-0 pixels. */
  tile: Rect;
  boxes: B[];
}

function intersection(a: Rect, b: Rect): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);

/** Intersection over the smaller of the two areas (0 when either is empty). */
function overlapOfSmaller(a: Rect, b: Rect): number {
  const small = Math.min(area(a), area(b));
  return small > 0 ? intersection(a, b) / small : 0;
}

/** Whether the box reaches an edge of its tile that is not an edge of the region run (within `tol` level-0 pixels). */
function cutByTile(b: Rect, tile: Rect, region: Rect, tol: number): boolean {
  const inner = (edge: number, regionEdge: number) => Math.abs(edge - regionEdge) > tol;
  return (
    (b.x0 <= tile.x0 + tol && inner(tile.x0, region.x0)) ||
    (b.y0 <= tile.y0 + tol && inner(tile.y0, region.y0)) ||
    (b.x1 >= tile.x1 - tol && inner(tile.x1, region.x1)) ||
    (b.y1 >= tile.y1 - tol && inner(tile.y1, region.y1))
  );
}

/**
 * The boxes of every tile, with those found twice at a seam merged. `region`
 * is the area run (level 0); `tol` is how close to a tile edge counts as cut
 * (level-0 pixels, default 1). Kept boxes come out best score first.
 */
export function mergeTileBoxes<B extends MergeBox>(tiles: readonly TileBoxes<B>[], region: Rect, minOverlap: number, tol = 1): B[] {
  const all = tiles.flatMap((t, ti) => t.boxes.map((b) => ({ b, ti, cut: cutByTile(b.shape, t.tile, region, tol) })));
  all.sort((p, q) => Number(p.cut) - Number(q.cut) || q.b.score - p.b.score);
  const kept: typeof all = [];
  for (const c of all) {
    const dup = kept.some(
      (k) =>
        k.ti !== c.ti &&
        k.b.labelIndex === c.b.labelIndex &&
        intersection(c.b.shape, tiles[k.ti]!.tile) > 0 &&
        intersection(k.b.shape, tiles[c.ti]!.tile) > 0 &&
        overlapOfSmaller(k.b.shape, c.b.shape) >= minOverlap
    );
    if (!dup) kept.push(c);
  }
  return kept.map((k) => k.b).sort((p, q) => q.score - p.score);
}
