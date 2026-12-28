/**
 * A uniform grid over axis-aligned boxes, for the finding matcher (#258,
 * slice G2). It finds every item whose box touches a query box, closed on
 * both sides, so a candidate test through the grid sees exactly the pairs a
 * test of every pair would see; the caller then applies the exact rule.
 *
 * Why it is exact: an item is put in every cell from floor((x0 − ox) / s) to
 * floor((x1 − ox) / s), and a query visits the same range for its own box.
 * When two closed intervals share a value v, both ranges hold v's cell,
 * because subtracting a constant and dividing by a positive one never
 * reverses the order of two numbers in floating point.
 *
 * Items much larger than a cell (a large tissue region) are kept in a list
 * every query visits, so one of them never fills thousands of cells.
 *
 * Pure: no DOM, no storage.
 */

/** Cells one item may cover before it goes on the always-visited list. */
const MAX_CELLS_PER_ITEM = 64;

/**
 * A built grid as plain numbers and typed arrays, so a worker can build it
 * and hand it to the page without copying (#258, slice V2).
 */
export interface BoxGridParts {
  boxes: Float64Array;
  ox: number;
  oy: number;
  maxX: number;
  maxY: number;
  size: number;
  nx: number;
  ny: number;
  start: Int32Array;
  items: Int32Array;
  big: Int32Array;
}

export class BoxGrid {
  private readonly ox: number;
  private readonly oy: number;
  private readonly maxX: number;
  private readonly maxY: number;
  private readonly size: number;
  private readonly nx: number;
  private readonly ny: number;
  /** Cell c holds items[start[c] .. start[c + 1]). */
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly big: Int32Array;
  private readonly seen: Int32Array;
  private stamp = 0;

  /** `boxes` holds x0, y0, x1, y1 for each item, x0 ≤ x1 and y0 ≤ y1. */
  constructor(private readonly boxes: Float64Array) {
    const n = boxes.length / 4;
    this.seen = new Int32Array(n);
    let ox = Infinity;
    let oy = Infinity;
    let mx = -Infinity;
    let my = -Infinity;
    const sizes = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      ox = Math.min(ox, boxes[4 * k]!);
      oy = Math.min(oy, boxes[4 * k + 1]!);
      mx = Math.max(mx, boxes[4 * k + 2]!);
      my = Math.max(my, boxes[4 * k + 3]!);
      sizes[k] = Math.max(boxes[4 * k + 2]! - boxes[4 * k]!, boxes[4 * k + 3]! - boxes[4 * k + 1]!);
    }
    if (n === 0) ox = oy = mx = my = 0;
    sizes.sort();
    const median = n > 0 ? sizes[n >> 1]! : 0;
    const w = mx - ox;
    const h = my - oy;
    // A cell about the size of a typical item, but no more cells than about 4 per item.
    const s = Math.max(median, Math.sqrt((w * h) / Math.max(1, 4 * n)), (Math.max(w, h) || 1) / 4096, 1e-9);
    this.ox = ox;
    this.oy = oy;
    this.maxX = mx;
    this.maxY = my;
    this.size = s;
    this.nx = Math.min(4096, Math.floor(w / s) + 1);
    this.ny = Math.min(4096, Math.floor(h / s) + 1);
    const counts = new Int32Array(this.nx * this.ny + 1);
    const bigList: number[] = [];
    const span = (k: number) => {
      const cx0 = this.cellX(boxes[4 * k]!);
      const cy0 = this.cellY(boxes[4 * k + 1]!);
      const cx1 = this.cellX(boxes[4 * k + 2]!);
      const cy1 = this.cellY(boxes[4 * k + 3]!);
      return [cx0, cy0, cx1, cy1] as const;
    };
    const isBig = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const [cx0, cy0, cx1, cy1] = span(k);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_CELLS_PER_ITEM) {
        isBig[k] = 1;
        bigList.push(k);
        continue;
      }
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) counts[cy * this.nx + cx + 1]!++;
    }
    for (let c = 1; c < counts.length; c++) counts[c]! += counts[c - 1]!;
    this.start = counts.slice();
    this.items = new Int32Array(counts[counts.length - 1]!);
    const fill = counts;
    for (let k = 0; k < n; k++) {
      if (isBig[k]) continue;
      const [cx0, cy0, cx1, cy1] = span(k);
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) this.items[fill[cy * this.nx + cx]!++] = k;
    }
    this.big = Int32Array.from(bigList);
  }

  /** The grid's arrays, for a transfer out of a worker. */
  parts(): BoxGridParts {
    const { boxes, ox, oy, maxX, maxY, size, nx, ny, start, items, big } = this;
    return { boxes, ox, oy, maxX, maxY, size, nx, ny, start, items, big };
  }

  /** The grid {@link parts} described, without building it again. */
  static fromParts(p: BoxGridParts): BoxGrid {
    const g = Object.create(BoxGrid.prototype) as BoxGrid;
    Object.assign(g, { ...p, seen: new Int32Array(p.boxes.length / 4), stamp: 0 });
    return g;
  }

  private cellX(x: number): number {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.ox) / this.size)));
  }

  private cellY(y: number): number {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.oy) / this.size)));
  }

  /** Calls `visit` once for every item whose box touches [x0, x1] × [y0, y1] (closed), in no set order. */
  query(x0: number, y0: number, x1: number, y1: number, visit: (k: number) => void): void {
    const b = this.boxes;
    const touches = (k: number) => b[4 * k]! <= x1 && x0 <= b[4 * k + 2]! && b[4 * k + 1]! <= y1 && y0 <= b[4 * k + 3]!;
    this.stamp++;
    if (this.stamp === 0x7fffffff) {
      this.seen.fill(0);
      this.stamp = 1;
    }
    for (const k of this.big) if (touches(k)) visit(k);
    if (this.items.length === 0 || x1 < this.ox || y1 < this.oy || x0 > this.maxX || y0 > this.maxY) return;
    const cx0 = this.cellX(x0);
    const cy0 = this.cellY(y0);
    const cx1 = this.cellX(x1);
    const cy1 = this.cellY(y1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * this.nx + cx;
        for (let q = this.start[c]!; q < this.start[c + 1]!; q++) {
          const k = this.items[q]!;
          if (this.seen[k] === this.stamp) continue;
          this.seen[k] = this.stamp;
          if (touches(k)) visit(k);
        }
      }
    }
  }
}
