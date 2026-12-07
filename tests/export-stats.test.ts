import { describe, expect, it } from 'vitest';
import { labelStats } from '../src/lib/export/stats';

describe('labelStats', () => {
  it('counts every non-zero label with its volume, named from the segments', () => {
    const labels = Uint8Array.from([0, 1, 1, 2, 0, 1, 3, 0]);
    const stats = labelStats(labels, [0.5, 0.5, 2], [
      { index: 1, label: 'Vessel' },
      { index: 2, label: 'Tumour' },
    ]);
    expect(stats).toEqual([
      { index: 1, label: 'Vessel', voxels: 3, ml: 0.0015 },
      { index: 2, label: 'Tumour', voxels: 1, ml: 0.0005 },
      { index: 3, label: 'Label 3', voxels: 1, ml: 0.0005 },
    ]);
  });

  it('lists named segments that were erased with zero voxels', () => {
    expect(labelStats(new Uint16Array(4), [1, 1, 1], [{ index: 1, label: 'Vessel' }])).toEqual([
      { index: 1, label: 'Vessel', voxels: 0, ml: 0 },
    ]);
  });
});
