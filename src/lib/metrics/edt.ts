/**
 * Exact Euclidean distance transform with anisotropic spacing (Felzenszwalb &
 * Huttenlocher, "Distance transforms of sampled functions": the lower envelope
 * of parabolas, one pass per axis with that axis's spacing). Linear in the
 * number of voxels; it replaces the O(|A|·|B|) brute-force surface-distance
 * search, so HD95 and ASSD are practical on a full CT grid.
 *
 * Ported from the released line (v0.16.2, commit cf6ca3c), with two changes:
 *  - the transform runs on the smallest box holding both voxel sets, not the
 *    whole grid: every site lies in the box, so the distances are the same, and
 *    the work and memory scale with the region the surfaces span;
 *  - each voxel keeps the index of its nearest site (an Int32, 4 bytes) instead
 *    of its squared distance (a Float64 plus a site mask, 9 bytes). Distances
 *    are worked out in double precision from the coordinates of that site, so
 *    they are as exact as the brute-force search. A Float32 distance would also
 *    take 4 bytes but is off by up to about 1e-6 mm.
 */

/** Marks a voxel with no site yet. */
const NONE = -1;

/**
 * For every voxel of a `dims` grid (x fastest), the flat index of its nearest
 * site under the anisotropic Euclidean distance; NONE when there is no site.
 * `site` holds, on entry, the voxel's own index at every site and NONE
 * elsewhere, and is overwritten.
 */
function nearestSites(
  site: Int32Array,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): void {
  const [nx, ny, nz] = dims;
  const [sx, sy, sz] = spacing;
  const nxny = nx * ny;
  const m = Math.max(nx, ny, nz);
  // One line's worth of working space, reused for every line.
  const f = new Float64Array(m);
  const s = new Int32Array(m);
  const v = new Int32Array(m);
  const zb = new Float64Array(m + 1);
  const next = new Int32Array(m);

  /** One 1-D pass along a line of `n` voxels starting at `base`, `step` apart, `w` mm apart. */
  const line = (base: number, n: number, step: number, w: number) => {
    // f[q]: squared distance from voxel q of the line to its nearest site so far,
    // which lies in the plane through q across this axis.
    let any = false;
    for (let q = 0; q < n; q++) {
      const idx = base + q * step;
      const t = site[idx]!;
      s[q] = t;
      if (t === NONE) f[q] = Infinity;
      else {
        f[q] = squaredDistance(idx, t, nx, nxny, spacing);
        any = true;
      }
    }
    if (!any) return;
    const w2 = w * w;
    let k = 0;
    v[0] = 0;
    zb[0] = -Infinity;
    zb[1] = Infinity;
    for (let q = 1; q < n; q++) {
      if (f[q] === Infinity) continue;
      if (f[v[k]!] === Infinity) {
        v[k] = q;
        continue;
      }
      let b: number;
      for (;;) {
        const p = v[k]!;
        b = (f[q]! + w2 * q * q - (f[p]! + w2 * p * p)) / (2 * w2 * (q - p));
        if (b <= zb[k]! && k > 0) k--;
        else break;
      }
      k++;
      v[k] = q;
      zb[k] = b;
      zb[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (zb[k + 1]! < q) k++;
      next[q] = s[v[k]!]!;
    }
    for (let q = 0; q < n; q++) site[base + q * step] = next[q]!;
  };

  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) line(nx * j + nxny * k, nx, 1, sx);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) line(i + nxny * k, ny, nx, sy);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) line(i + nx * j, nz, nxny, sz);
}

/** Squared distance (mm²) between voxels `i` and `t` of a grid `nx` wide and `nxny` per slice. */
function squaredDistance(i: number, t: number, nx: number, nxny: number, spacing: readonly [number, number, number]): number {
  const iz = Math.floor(i / nxny);
  const ir = i - iz * nxny;
  const iy = Math.floor(ir / nx);
  const tz = Math.floor(t / nxny);
  const tr = t - tz * nxny;
  const ty = Math.floor(tr / nx);
  const dx = (ir - iy * nx - (tr - ty * nx)) * spacing[0];
  const dy = (iy - ty) * spacing[1];
  const dz = (iz - tz) * spacing[2];
  return dx * dx + dy * dy + dz * dz;
}

/** Squared distance (mm²) from every voxel to the nearest non-zero site; Infinity where there is no site. */
export function edtSquared(
  sites: Uint8Array,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number]
): Float64Array {
  const n = sites.length;
  const site = new Int32Array(n);
  for (let i = 0; i < n; i++) site[i] = sites[i] ? i : NONE;
  nearestSites(site, dims, spacing);
  const out = new Float64Array(n);
  const nxny = dims[0] * dims[1];
  for (let i = 0; i < n; i++) {
    const t = site[i]!;
    out[i] = t === NONE ? Infinity : squaredDistance(i, t, dims[0], nxny, spacing);
  }
  return out;
}

/**
 * Distances (mm) from each voxel index in `from` to the nearest index in `to`,
 * on a grid of `dims` (x fastest). Exact: the same distances as a search over
 * every voxel of `to`, up to floating-point rounding. Memory: 4 bytes per voxel
 * of the box the two sets span, plus the result.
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
  const site = new Int32Array(bx * by * bz).fill(NONE);
  for (const i of to) {
    const l = local(i);
    site[l] = l;
  }
  nearestSites(site, [bx, by, bz], spacing);
  const bxby = bx * by;
  return from.map((i) => {
    const l = local(i);
    const t = site[l]!;
    return t === NONE ? Infinity : Math.sqrt(squaredDistance(l, t, bx, bxby, spacing));
  });
}
