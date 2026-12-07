import { describe, expect, it } from 'vitest';
import { lazySeriesSource } from '../src/lib/ohif/series-source';

describe('current series as an image source', () => {
  it('reads the voxels once, on first use, and returns axial slices', async () => {
    let loads = 0;
    const voxels = Int16Array.from({ length: 2 * 3 * 4 }, (_, i) => i);
    const src = lazySeriesSource('CT_AVM', 4, async () => {
      loads++;
      return { voxels, dims: [2, 3, 4] };
    });
    expect(src.label).toBe('CT_AVM');
    expect(src.count).toBe(4);
    expect(loads).toBe(0);
    const s2 = await src.get(2);
    expect([s2.width, s2.height, s2.channels]).toEqual([2, 3, 1]);
    expect(Array.from(s2.data)).toEqual([12, 13, 14, 15, 16, 17]);
    await src.get(0);
    expect(loads).toBe(1);
  });

  it('reports a slice-count change, and retries after a failed read', async () => {
    let fail = true;
    const src = lazySeriesSource('x', 2, async () => {
      if (fail) throw new Error('viewer not ready');
      return { voxels: new Uint8Array(3), dims: [1, 1, 3] };
    });
    await expect(src.get(0)).rejects.toThrow('viewer not ready');
    fail = false;
    await expect(src.get(0)).rejects.toThrow('now has 3 slices, not 2');
  });
});
