/**
 * The surface-distance code of src/lib/metrics/segmentation.ts as it was before the
 * distance transform (src/lib/metrics/edt.ts) was ported, kept so tests/edt.test.ts can
 * show that the new code gives the same HD95 and ASSD: a brute-force search, for every
 * surface voxel of one mask, over every surface voxel of the other.
 *
 * The bodies are the old functions, unchanged: `export` was added, surfaceMetrics is named
 * surfaceMetricsBeforeEdt here, and surfaceVoxels (which did not change) is imported from
 * the app. Do not fix or tidy it.
 */
import { surfaceVoxels } from '../../src/lib/metrics/segmentation';

/**
 * Directed nearest-surface distances (mm) from every voxel in `from` to the
 * nearest voxel in `to`. Brute force O(|from|·|to|); callers should run this
 * off the main thread for large volumes.
 */
export function directedDistances(
  from: number[],
  to: number[],
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): number[] {
  const [nx, ny] = dims;
  const [sx, sy, sz] = spacing;
  const nxny = nx * ny;
  // Pre-decode `to` into world coords.
  const tx = new Float64Array(to.length);
  const ty = new Float64Array(to.length);
  const tz = new Float64Array(to.length);
  for (let j = 0; j < to.length; j++) {
    const idx = to[j]!;
    const z = Math.floor(idx / nxny);
    const rem = idx - z * nxny;
    const y = Math.floor(rem / nx);
    const x = rem - y * nx;
    tx[j] = x * sx;
    ty[j] = y * sy;
    tz[j] = z * sz;
  }
  const out = new Array<number>(from.length);
  for (let i = 0; i < from.length; i++) {
    const idx = from[i]!;
    const z = Math.floor(idx / nxny);
    const rem = idx - z * nxny;
    const y = Math.floor(rem / nx);
    const x = rem - y * nx;
    const wx = x * sx;
    const wy = y * sy;
    const wz = z * sz;
    let best = Infinity;
    for (let j = 0; j < to.length; j++) {
      const dx = wx - tx[j]!;
      const dy = wy - ty[j]!;
      const dz = wz - tz[j]!;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) best = d2;
    }
    out[i] = Math.sqrt(best);
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  const frac = rank - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

interface SurfaceMetrics {
  hd95Mm: number;
  assdMm: number;
}

/** HD95 (max of directed 95th percentiles) and ASSD (mean of all symmetric distances). */
export function surfaceMetricsBeforeEdt(
  ref: Uint8Array,
  pred: Uint8Array,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): SurfaceMetrics {
  const sa = surfaceVoxels(ref, dims);
  const sb = surfaceVoxels(pred, dims);
  if (sa.length === 0 || sb.length === 0) {
    return { hd95Mm: NaN, assdMm: NaN };
  }
  const dAB = directedDistances(sa, sb, dims, spacing);
  const dBA = directedDistances(sb, sa, dims, spacing);
  const sortedAB = [...dAB].sort((a, b) => a - b);
  const sortedBA = [...dBA].sort((a, b) => a - b);
  const hd95 = Math.max(percentile(sortedAB, 95), percentile(sortedBA, 95));
  const all = dAB.concat(dBA);
  const assd = all.reduce((s, v) => s + v, 0) / all.length;
  return { hd95Mm: hd95, assdMm: assd };
}

