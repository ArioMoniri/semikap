/**
 * Surface distances (HD95, ASSD) through an exact distance transform (ported from the
 * released line, v0.16.2 commit cf6ca3c).
 *
 * The old code searched, for every surface voxel of one mask, every surface voxel of the
 * other: O(|A|·|B|), which on a full CT grid took minutes per label. The distance transform
 * (Felzenszwalb and Huttenlocher, one pass per axis with that axis's spacing) gives the same
 * exact Euclidean distances in time linear in the voxels of the box the two surfaces span.
 *
 * Only the computation changed. What an empty surface gives (NaN when one mask is empty,
 * 0 when both are) is the app's existing rule and is checked here to be unchanged.
 *
 * The masks are MADE UP (seeded random voxels and blobs) because the reference here is the
 * old brute-force code itself (tests/fixtures/surface-metrics-before-edt.ts): every distance
 * it gives is compared with the new one. tests/metrics.reference.test.ts keeps its
 * independently computed HD95 and ASSD and runs through the new code unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import { directedDistancesEdt, edtSquared } from '../src/lib/metrics/edt';
import { segmentationMetrics, surfaceMetrics, surfaceVoxels } from '../src/lib/metrics/segmentation';
import { directedDistances as bruteDirected, surfaceMetricsBeforeEdt } from './fixtures/surface-metrics-before-edt';

// The brute-force reference is slow by design; the margin is for a busy machine.
vi.setConfig({ testTimeout: 120_000 });

type Dims = [number, number, number];

/** Seeded linear congruential generator: the same masks on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

/** A random blob: voxels within a noisy ellipsoid, centre and radii from the generator. */
function blob(dims: Dims, r: () => number, density = 0.9): Uint8Array {
  const [nx, ny, nz] = dims;
  const out = new Uint8Array(nx * ny * nz);
  const c = [nx * (0.3 + 0.4 * r()), ny * (0.3 + 0.4 * r()), nz * (0.3 + 0.4 * r())];
  const rad = [nx * (0.15 + 0.2 * r()), ny * (0.15 + 0.2 * r()), nz * (0.15 + 0.2 * r())];
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const q = ((x - c[0]!) / rad[0]!) ** 2 + ((y - c[1]!) / rad[1]!) ** 2 + ((z - c[2]!) / rad[2]!) ** 2;
        if (q < 1 && r() < density) out[x + nx * (y + ny * z)] = 1;
      }
  return out;
}

const maxAbsDiff = (a: number[], b: number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

describe('exact anisotropic distance transform', () => {
  it('equals the brute-force nearest-site distance at every voxel (random sparse sites, anisotropic spacing)', () => {
    const r = rng(7);
    const dims: Dims = [9, 7, 5];
    const sp: Dims = [0.7, 0.9, 2.5];
    const n = dims[0] * dims[1] * dims[2];
    for (let trial = 0; trial < 5; trial++) {
      const sites = new Uint8Array(n);
      for (let i = 0; i < n; i++) sites[i] = r() < 0.05 ? 1 : 0;
      sites[Math.floor(r() * n)] = 1;
      const d2 = edtSquared(sites, dims, sp);
      const to = [...sites.keys()].filter((i) => sites[i]);
      const all = [...Array(n).keys()];
      const brute = bruteDirected(all, to, dims, sp);
      expect(maxAbsDiff(all.map((i) => Math.sqrt(d2[i]!)), brute)).toBeLessThan(1e-9);
    }
  });

  it('a single site: the distance is the anisotropic Euclidean distance to it', () => {
    const dims: Dims = [5, 4, 3];
    const sp: Dims = [0.5, 1.5, 3];
    const sites = new Uint8Array(60);
    sites[2 + 5 * (1 + 4 * 1)] = 1;
    const d2 = edtSquared(sites, dims, sp);
    for (let z = 0; z < 3; z++)
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < 5; x++) {
          const want = ((x - 2) * 0.5) ** 2 + ((y - 1) * 1.5) ** 2 + ((z - 1) * 3) ** 2;
          expect(d2[x + 5 * (y + 4 * z)]).toBeCloseTo(want, 12);
        }
  });

  it('no site at all: every distance is infinite', () => {
    expect([...edtSquared(new Uint8Array(24), [4, 3, 2], [1, 1, 1])].every((v) => v === Infinity)).toBe(true);
  });

  it('directed surface distances equal the old brute-force search (random masks, anisotropic spacing)', () => {
    const r = rng(11);
    const dims: Dims = [12, 10, 6];
    const sp: Dims = [0.8, 0.8, 2];
    const n = dims[0] * dims[1] * dims[2];
    const a = new Uint8Array(n);
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      a[i] = r() < 0.4 ? 1 : 0;
      b[i] = r() < 0.4 ? 1 : 0;
    }
    const sa = surfaceVoxels(a, dims);
    const sb = surfaceVoxels(b, dims);
    expect(maxAbsDiff(directedDistancesEdt(sa, sb, dims, sp), bruteDirected(sa, sb, dims, sp))).toBeLessThan(1e-9);
    expect(maxAbsDiff(directedDistancesEdt(sb, sa, dims, sp), bruteDirected(sb, sa, dims, sp))).toBeLessThan(1e-9);
  });

  it('surfaces far apart in opposite corners: still exact (the transform runs on the box both span)', () => {
    const dims: Dims = [30, 20, 10];
    const sp: Dims = [0.6, 0.6, 3];
    const n = 30 * 20 * 10;
    const a = new Uint8Array(n);
    const b = new Uint8Array(n);
    for (let z = 0; z < 2; z++) for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) a[x + 30 * (y + 20 * z)] = 1;
    for (let z = 7; z < 9; z++) for (let y = 15; y < 18; y++) for (let x = 24; x < 28; x++) b[x + 30 * (y + 20 * z)] = 1;
    const sa = surfaceVoxels(a, dims);
    const sb = surfaceVoxels(b, dims);
    expect(maxAbsDiff(directedDistancesEdt(sa, sb, dims, sp), bruteDirected(sa, sb, dims, sp))).toBeLessThan(1e-9);
    expect(maxAbsDiff(directedDistancesEdt(sb, sa, dims, sp), bruteDirected(sb, sa, dims, sp))).toBeLessThan(1e-9);
  });
});

describe('HD95 and ASSD are unchanged', () => {
  it('equal the old code on random anisotropic masks, on small surfaces and on surfaces large enough for the transform', () => {
    const r = rng(2026);
    const cases: Array<{ dims: Dims; sp: Dims }> = [
      { dims: [10, 9, 5], sp: [0.7, 0.9, 2.5] },
      { dims: [24, 20, 8], sp: [0.8, 0.8, 3] },
      { dims: [48, 44, 16], sp: [0.49, 0.49, 1.25] },
      { dims: [64, 56, 12], sp: [0.7, 0.7, 5] },
    ];
    let transformRuns = 0;
    for (const { dims, sp } of cases) {
      for (let trial = 0; trial < 3; trial++) {
        const a = blob(dims, r);
        const b = blob(dims, r);
        const sa = surfaceVoxels(a, dims).length;
        const sb = surfaceVoxels(b, dims).length;
        if (sa * sb > 4_000_000) transformRuns++;
        const now = surfaceMetrics(a, b, dims, sp);
        const before = surfaceMetricsBeforeEdt(a, b, dims, sp);
        expect(Number.isFinite(now.hd95Mm)).toBe(true);
        expect(Math.abs(now.hd95Mm - before.hd95Mm)).toBeLessThan(1e-9);
        expect(Math.abs(now.assdMm - before.assdMm)).toBeLessThan(1e-9);
      }
    }
    // Both code paths were compared, not only the brute-force one kept for small surfaces.
    expect(transformRuns).toBeGreaterThan(0);
    expect(transformRuns).toBeLessThan(cases.length * 3);
  });

  it('what an empty surface gives is unchanged: NaN when one mask is empty, 0 when both are', () => {
    const dims: Dims = [40, 40, 10];
    const n = 16_000;
    const big = blob(dims, rng(3), 1);
    const none = new Uint8Array(n);
    for (const [a, b] of [
      [big, none],
      [none, big],
    ] as const) {
      const now = surfaceMetrics(a, b, dims, [1, 1, 2]);
      const before = surfaceMetricsBeforeEdt(a, b, dims, [1, 1, 2]);
      expect(Number.isNaN(now.hd95Mm) && Number.isNaN(now.assdMm)).toBe(true);
      expect(Number.isNaN(before.hd95Mm) && Number.isNaN(before.assdMm)).toBe(true);
      const m = segmentationMetrics(a, b, dims, [1, 1, 2], 1);
      expect(Number.isNaN(m.hd95Mm) && Number.isNaN(m.assdMm)).toBe(true);
    }
    const both = segmentationMetrics(none, none, dims, [1, 1, 2], 1);
    expect([both.hd95Mm, both.assdMm]).toEqual([0, 0]);
  });

  it('two large spheres on a 160 × 160 × 80 grid: the surface metrics come back, in the expected range', () => {
    const dims: Dims = [160, 160, 80];
    const n = dims[0] * dims[1] * dims[2];
    const a = new Uint8Array(n);
    const b = new Uint8Array(n);
    for (let z = 0; z < 80; z++)
      for (let y = 0; y < 160; y++)
        for (let x = 0; x < 160; x++) {
          const i = x + 160 * (y + 160 * z);
          if ((x - 80) ** 2 + (y - 80) ** 2 + (z - 40) ** 2 * 4 < 60 ** 2) a[i] = 1;
          if ((x - 83) ** 2 + (y - 80) ** 2 + (z - 40) ** 2 * 4 < 58 ** 2) b[i] = 1;
        }
    const m = surfaceMetrics(a, b, dims, [1, 1, 1]);
    expect(m.hd95Mm).toBeGreaterThan(2);
    expect(m.hd95Mm).toBeLessThan(8);
    expect(m.assdMm).toBeGreaterThan(0);
    expect(m.assdMm).toBeLessThan(m.hd95Mm);
  });
});
