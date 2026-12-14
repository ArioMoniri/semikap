/**
 * Which computation surfaceMetrics uses, either side of its switch: the brute-force search
 * up to 4,000,000 pairs of surface voxels (2,000 × 2,000 here), the distance transform of
 * src/lib/metrics/edt.ts above it (2,000 × 2,001). Moving or flipping the switch turns this
 * red. Both sides give the old code's numbers (tests/fixtures/surface-metrics-before-edt.ts).
 *
 * The masks are MADE UP: isolated voxels on a lattice, so every voxel is a surface voxel and
 * the counts are exact.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as Edt from '../src/lib/metrics/edt';

const h = vi.hoisted(() => ({ edtCalls: 0 }));

vi.mock('../src/lib/metrics/edt', async (importOriginal) => {
  const actual = await importOriginal<typeof Edt>();
  return {
    ...actual,
    directedDistancesEdt: (...args: Parameters<typeof actual.directedDistancesEdt>) => {
      h.edtCalls++;
      return actual.directedDistancesEdt(...args);
    },
  };
});

const { surfaceMetrics, surfaceVoxels } = await import('../src/lib/metrics/segmentation');
const { surfaceMetricsBeforeEdt } = await import('./fixtures/surface-metrics-before-edt');

vi.setConfig({ testTimeout: 120_000 });

type Dims = [number, number, number];
const dims: Dims = [42, 20, 20];
const spacing: Dims = [0.7, 0.9, 2.5];
const at = (x: number, y: number, z: number) => x + dims[0] * (y + dims[1] * z);

/** 2,000 isolated voxels at x = offset, offset + 2, … (20 × 10 × 10 lattice points). */
function lattice(offset: number): Uint8Array {
  const m = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (let z = 0; z < 20; z += 2) for (let y = 0; y < 20; y += 2) for (let x = 0; x < 20; x++) m[at(2 * x + offset, y, z)] = 1;
  return m;
}

describe('surfaceMetrics: brute force up to 4,000,000 surface pairs, the distance transform above', () => {
  const a = lattice(0);

  it('2,000 × 2,000 pairs: the brute-force search', () => {
    const b = lattice(1);
    expect([surfaceVoxels(a, dims).length, surfaceVoxels(b, dims).length]).toEqual([2000, 2000]);
    h.edtCalls = 0;
    const now = surfaceMetrics(a, b, dims, spacing);
    expect(h.edtCalls).toBe(0);
    const before = surfaceMetricsBeforeEdt(a, b, dims, spacing);
    expect(now.hd95Mm).toBeCloseTo(before.hd95Mm, 12);
    expect(now.assdMm).toBeCloseTo(before.assdMm, 12);
  });

  it('2,000 × 2,001 pairs: the distance transform, once in each direction', () => {
    const b = lattice(1);
    b[at(41, 19, 19)] = 1;
    expect([surfaceVoxels(a, dims).length, surfaceVoxels(b, dims).length]).toEqual([2000, 2001]);
    h.edtCalls = 0;
    const now = surfaceMetrics(a, b, dims, spacing);
    expect(h.edtCalls).toBe(2);
    const before = surfaceMetricsBeforeEdt(a, b, dims, spacing);
    expect(now.hd95Mm).toBeCloseTo(before.hd95Mm, 9);
    expect(now.assdMm).toBeCloseTo(before.assdMm, 9);
  });
});
