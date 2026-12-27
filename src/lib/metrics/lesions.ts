/**
 * Lesion-wise detection for the tumour structure: reference lesions are
 * 26-connected components of the reference tumour mask with volume ≥ a
 * minimum (0.5 mL unless the caller gives another). Lesions and predicted
 * components are matched one to one over overlapping pairs: the most pairs
 * (maximum-cardinality matching), then the largest total overlap in voxels,
 * then lower lesion numbers (see maximumMatching). So one predicted blob
 * spanning two lesions detects one of them, and a blob that also touches a
 * second lesion does not take that lesion's only match away. A
 * matched lesion is detected (TP), an unmatched one missed (FN). Predicted
 * components ≥ the same minimum that touch no reference tumour voxel are
 * false-positive components; one that touches reference tumour but is left
 * unmatched (a second piece of a split lesion) is neither.
 * (v0.16.2 counted a lesion as detected when any predicted voxel touched it,
 * so a prediction covering the whole volume detected every lesion.)
 * Volumes are x-fastest: index = x + nx * (y + ny * z).
 *
 * Mask-based, one structure at a time. ./detection.ts is the box-based
 * (IoU-matched bounding boxes) counterpart; the two do not share code.
 * Ported from the released line (v0.16.2).
 */

const DEFAULT_MIN_LESION_ML = 0.5;

export interface LesionDetection {
  minVolumeMl: number;
  /** Reference lesions ≥ minVolumeMl. */
  refLesions: number;
  tp: number;
  fn: number;
  /** Predicted components ≥ minVolumeMl with no reference-tumour overlap. */
  fpComponents: number;
  /**
   * Every reference tumour component (including those below minVolumeMl, which are not scored):
   * volume in mL and whether any voxel was predicted tumour. Optional — older records lack it.
   */
  refComponents?: { volumeMl: number; detected: boolean }[];
}

/** 26-connected component labels (0 = background, 1..count) and voxel counts per id. */
export function labelComponents26(
  mask: ArrayLike<number>,
  dims: readonly [number, number, number]
): { labels: Int32Array; count: number; sizes: number[] } {
  const [nx, ny, nz] = dims;
  const sxy = nx * ny;
  const n = sxy * nz;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const sizes = [0];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || labels[s]) continue;
    id++;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    labels[s] = id;
    while (head < tail) {
      const i = queue[head++]!;
      const x = i % nx;
      const y = ((i - x) / nx) % ny;
      const z = (i - x - nx * y) / sxy;
      for (let dz = -1; dz <= 1; dz++) {
        const zz = z + dz;
        if (zz < 0 || zz >= nz) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= ny) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= nx) continue;
            const j = xx + nx * (yy + ny * zz);
            if (mask[j] && !labels[j]) {
              labels[j] = id;
              queue[tail++] = j;
            }
          }
        }
      }
    }
    sizes.push(tail);
  }
  return { labels, count: id, sizes };
}

/**
 * Maximum-cardinality one-to-one matching of lesions (a) to predicted
 * components (b) over overlapping pairs; among matchings with the most pairs,
 * the largest total overlap; among those, lesions with lower numbers (first in
 * raster order). Solved per connected group of overlapping components with the
 * Hungarian algorithm on integer weights that encode the three goals in order.
 */
function maximumMatching(edges: readonly { a: number; b: number; n: number }[]): Map<number, number> {
  const out = new Map<number, number>();
  // Connected groups of the overlap graph (union-find on "a<id>" / "b<id>").
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x) ?? x;
    while (p !== (parent.get(p) ?? p)) p = parent.get(p)!;
    parent.set(x, p);
    return p;
  };
  for (const e of edges) {
    const ra = find(`a${e.a}`);
    const rb = find(`b${e.b}`);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, { a: number; b: number; n: number }[]>();
  for (const e of edges) {
    const g = find(`a${e.a}`);
    groups.set(g, [...(groups.get(g) ?? []), e]);
  }
  for (const group of groups.values()) {
    const as = [...new Set(group.map((e) => e.a))].sort((x, y) => x - y);
    const bs = [...new Set(group.map((e) => e.b))].sort((x, y) => x - y);
    const total = group.reduce((t, e) => t + e.n, 0);
    const rank = as.length + 1;
    // weight = pair · (S·Q) + overlap · Q + (rank − lesion position): each term outweighs the sum of the later ones.
    let q = rank * rank + 1;
    if ((total + 1) * q * Math.min(as.length, bs.length) * 2 > Number.MAX_SAFE_INTEGER) q = 1;
    const pairW = (total + 1) * q;
    const w = as.map(() => new Array<number>(bs.length).fill(0));
    for (const e of group) {
      const i = as.indexOf(e.a);
      w[i]![bs.indexOf(e.b)] = pairW + e.n * q + (q > 1 ? rank - (i + 1) : 0);
    }
    const transpose = as.length > bs.length;
    const rows = transpose ? bs.length : as.length;
    const cols = transpose ? as.length : bs.length;
    const weight = (i: number, j: number) => (transpose ? w[j]![i]! : w[i]![j]!);
    for (const [i, j] of hungarianMax(rows, cols, weight)) {
      const ai = transpose ? j : i;
      const bi = transpose ? i : j;
      if (w[ai]![bi]! > 0) out.set(as[ai]!, bs[bi]!);
    }
  }
  return out;
}

/**
 * Maximum-weight assignment of rows to distinct columns (rows ≤ cols),
 * Hungarian algorithm with potentials. Every row is assigned; a caller that
 * wants only some pairs gives the others weight 0 and drops them. Pairs come
 * in column order. Shared with the finding matcher (geometry/match.ts).
 */
export function hungarianMax(rows: number, cols: number, weight: (i: number, j: number) => number): [number, number][] {
  let maxW = 0;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) maxW = Math.max(maxW, weight(i, j));
  const cost = (i: number, j: number) => maxW - weight(i, j);
  const u = new Array<number>(rows + 1).fill(0);
  const v = new Array<number>(cols + 1).fill(0);
  const p = new Array<number>(cols + 1).fill(0);
  const way = new Array<number>(cols + 1).fill(0);
  for (let i = 1; i <= rows; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(cols + 1).fill(Infinity);
    const used = new Array<boolean>(cols + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= cols; j++) {
        if (used[j]) continue;
        const cur = cost(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= cols; j++) {
        if (used[j]) {
          u[p[j]!]! += delta;
          v[j]! -= delta;
        } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const out: [number, number][] = [];
  for (let j = 1; j <= cols; j++) if (p[j]) out.push([p[j]! - 1, j - 1]);
  return out;
}

/** Lesion-wise detection of binary (0/1) reference vs predicted tumour masks on one grid. */
export function lesionDetection(
  ref: Uint8Array,
  pred: Uint8Array,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number],
  minVolumeMl = DEFAULT_MIN_LESION_ML
): LesionDetection {
  const voxelMl = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  const big = (voxels: number) => voxels * voxelMl >= minVolumeMl - 1e-12;
  const r = labelComponents26(ref, dims);
  const p = labelComponents26(pred, dims);
  const hit = new Uint8Array(r.count + 1);
  const touches = new Uint8Array(p.count + 1);
  // Overlap voxels per (reference component, predicted component).
  const overlap = new Map<number, number>();
  const stride = p.count + 1;
  for (let i = 0; i < ref.length; i++) {
    if (ref[i] && pred[i]) {
      const a = r.labels[i]!;
      const b = p.labels[i]!;
      hit[a] = 1;
      touches[b] = 1;
      const key = a * stride + b;
      overlap.set(key, (overlap.get(key) ?? 0) + 1);
    }
  }
  // One-to-one matching of scored lesions: the most pairs, then the largest total overlap, then lower lesion numbers.
  const refMatched = new Uint8Array(r.count + 1);
  for (const [a] of maximumMatching(
    [...overlap].map(([key, n]) => ({ a: Math.floor(key / stride), b: key % stride, n })).filter((q) => big(r.sizes[q.a]!))
  ))
    refMatched[a] = 1;
  let refLesions = 0;
  let tp = 0;
  const refComponents: { volumeMl: number; detected: boolean }[] = [];
  for (let k = 1; k <= r.count; k++) {
    const scored = big(r.sizes[k]!);
    // Lesions below the minimum are not scored; for them "detected" means touched.
    refComponents.push({ volumeMl: +(r.sizes[k]! * voxelMl).toPrecision(5), detected: scored ? !!refMatched[k] : !!hit[k] });
    if (!scored) continue;
    refLesions++;
    if (refMatched[k]) tp++;
  }
  let fpComponents = 0;
  for (let k = 1; k <= p.count; k++) if (big(p.sizes[k]!) && !touches[k]) fpComponents++;
  refComponents.sort((a, b) => b.volumeMl - a.volumeMl);
  return { minVolumeMl, refLesions, tp, fn: refLesions - tp, fpComponents, refComponents };
}
