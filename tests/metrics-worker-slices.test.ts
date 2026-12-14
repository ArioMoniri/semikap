/**
 * The metrics worker's slice method (#132) passes the axis on and returns
 * both results. The masks are made up and tiny so the answer is known by
 * hand: on a 3 × 1 × 1 grid, cutting across x gives three one-voxel slices.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { MetricsApi } from '../src/workers/metrics.worker';

const exposed: { api: MetricsApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: MetricsApi) => {
    exposed.api = api;
  },
  transfer: <T>(x: T) => x,
}));

describe('computeReaderAgreementBySlice', () => {
  beforeAll(async () => {
    await import('../src/workers/metrics.worker');
  });

  it('cuts across the axis it is given and returns the whole-volume agreement with it', async () => {
    // A marks x 0 and 1; B marks x 1 and 2. Across x: slice 0 A only, slice 1 both (1), slice 2 B only.
    const readers = [
      { reader: 'A', mask: Uint8Array.from([1, 1, 0]) },
      { reader: 'B', mask: Uint8Array.from([0, 1, 1]) },
    ];
    const out = await exposed.api!.computeReaderAgreementBySlice(
      readers,
      { dims: [3, 1, 1], spacing: [1, 1, 1] },
      0
    );
    expect(out.slices.axis).toBe(0);
    expect(out.slices.slices).toBe(3);
    expect(out.slices.all.rows.map((r) => [r.slice, r.lowest, r.oneReader])).toEqual([
      [0, 0, true],
      [1, 1, false],
      [2, 0, true],
    ]);
    // Whole volume: 2·1 / (2 + 2) = 0.5.
    expect(out.agreement.labels[0]!.summary.dice!.mean).toBe(0.5);
    // Across z there is one slice with all three voxels.
    const z = await exposed.api!.computeReaderAgreementBySlice(
      readers,
      { dims: [3, 1, 1], spacing: [1, 1, 1] },
      2
    );
    expect(z.slices.all.rows.map((r) => r.slice)).toEqual([0]);
  });
});
