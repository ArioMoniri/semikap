/**
 * Exact squared Euclidean distance transform with anisotropic spacing
 * (Felzenszwalb & Huttenlocher, "Distance transforms of sampled functions":
 * the lower envelope of parabolas, one pass per axis with that axis's spacing).
 * Linear in the number of voxels; it replaces the O(|A|·|B|) brute-force
 * surface-distance search, so HD95 and ASSD are practical on a full CT grid.
 *
 * Ported from the released line (v0.16.2, commit cf6ca3c). Here the transform
 * runs on the smallest box holding both voxel sets, not the whole grid: every
 * site lies in the box, so the distances are the same, and the work and memory
 * scale with the region the surfaces span.
 */

/** 1-D squared-distance transform of `f` (Infinity = no site) along a line with sample step `w`. */
function dt1d(f: Float64Array, n: number, w: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  const w2 = w * w;
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    if (f[q] === Infinity) continue;
    if (f[v[k]!] === Infinity) {
      v[k] = q;
      continue;
    }
    let s: number;
    for (;;) {
      const p = v[k]!;
      s = (f[q]! + w2 * q * q - (f[p]! + w2 * p * p)) / (2 * w2 * (q - p));
      if (s <= z[k]! && k > 0) k--;
      else break;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  if (f[v[0]!] === Infinity) {
    d.fill(Infinity, 0, n);
    return;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const p = v[k]!;
    d[q] = w2 * (q - p) * (q - p) + f[p]!;
  }
}

/** Squared distance (mm²) from every voxel to the nearest non-zero site; Infinity where there is no site. */
export function edtSquared(
  sites: Uint8Array,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): Float64Array {
  const [nx, ny, nz] = dims;
  const out = new Float64Array(nx * ny * nz);
  for (let i = 0; i < out.length; i++) out[i] = sites[i] ? 0 : Infinity;
  const m = Math.max(nx, ny, nz);
  const f = new Float64Array(m);
  const d = new Float64Array(m);
  const v = new Int32Array(m);
  const z = new Float64Array(m + 1);
  const line = (base: number, len: number, step: number, w: number) => {
    for (let q = 0; q < len; q++) f[q] = out[base + q * step]!;
    dt1d(f, len, w, d, v, z);
    for (let q = 0; q < len; q++) out[base + q * step] = d[q]!;
  };
  const nxny = nx * ny;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) line(nx * j + nxny * k, nx, 1, spacing[0]);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) line(i + nxny * k, ny, nx, spacing[1]);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) line(i + nx * j, nz, nxny, spacing[2]);
  return out;
}

/**
 * Distances (mm) from each voxel index in `from` to the nearest index in `to`,
 * on a grid of `dims` (x fastest). Exact: the same distances as a search over
 * every voxel of `to`, up to floating-point rounding.
 */
export function directedDistancesEdt(
  from: readonly number[],
  to: readonly number[],
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): number[] {
  const [nx, ny] = dims;
  const nxny = nx * ny;
  // The box holding both sets.
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  let z1 = -1;
  const grow = (idx: number) => {
    const z = Math.floor(idx / nxny);
    const rem = idx - z * nxny;
    const y = Math.floor(rem / nx);
    const x = rem - y * nx;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  };
  for (const i of from) grow(i);
  for (const i of to) grow(i);
  if (x1 < 0) return [];
  const bx = x1 - x0 + 1;
  const by = y1 - y0 + 1;
  const bz = z1 - z0 + 1;
  const local = (idx: number) => {
    const z = Math.floor(idx / nxny);
    const rem = idx - z * nxny;
    const y = Math.floor(rem / nx);
    const x = rem - y * nx;
    return x - x0 + bx * (y - y0 + by * (z - z0));
  };
  const sites = new Uint8Array(bx * by * bz);
  for (const i of to) sites[local(i)] = 1;
  const d2 = edtSquared(sites, [bx, by, bz], spacing);
  return from.map((i) => Math.sqrt(d2[local(i)]!));
}
