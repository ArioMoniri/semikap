/**
 * Lesion-wise detection for the tumour structure: reference lesions are
 * 26-connected components of the reference tumour mask with volume ≥ a
 * minimum (0.5 mL unless the caller gives another). Lesions and predicted
 * components are matched one to one by overlap: pairs are taken largest
 * overlap (voxels) first, each lesion and each predicted component at most
 * once, so one predicted blob spanning two lesions detects one of them. A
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
  // One-to-one matching of scored lesions, largest overlap first (ties: lower ids first).
  const pairs = [...overlap]
    .map(([key, n]) => ({ a: Math.floor(key / stride), b: key % stride, n }))
    .filter((q) => big(r.sizes[q.a]!))
    .sort((x, y) => y.n - x.n || x.a - y.a || x.b - y.b);
  const refMatched = new Uint8Array(r.count + 1);
  const predUsed = new Uint8Array(p.count + 1);
  for (const q of pairs) {
    if (refMatched[q.a] || predUsed[q.b]) continue;
    refMatched[q.a] = 1;
    predUsed[q.b] = 1;
  }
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
