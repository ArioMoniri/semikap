import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  caseMasksFor,
  clearCaseMasks,
  forgetCaseMasks,
  keepCaseMasks,
} from '../src/lib/benchmark/case-masks';
import { REFERENCE_HU } from '../src/lib/benchmark/image-example';
import { memoryKV } from '../src/lib/state/profile-data';
import { useBenchmarkStore } from '../src/lib/state/benchmarkStore';
import {
  followActiveProfile,
  setComparisonStorage,
  useComparisonStore,
} from '../src/lib/state/comparisonStore';
import type { NewComparison } from '../src/lib/benchmark/comparisons';

/**
 * #155 review: the cases kept for "Open in Review" are bounded by bytes as
 * well as by count, and let go when the profile changes or their comparison
 * is deleted. The masks are the real chest CT's voxels over 200 HU and over
 * 150 HU (examples/real/chest_ct.nii.gz), as the example comparison keeps.
 */

const CT = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));
const view = new DataView(CT.buffer, CT.byteOffset, CT.byteLength);
const DIMS = [view.getInt16(42, true), view.getInt16(44, true), view.getInt16(46, true)] as [
  number,
  number,
  number,
];
const N = DIMS[0] * DIMS[1] * DIMS[2];
function over(hu: number): Uint8Array {
  const off = view.getFloat32(108, true);
  const slope = view.getFloat32(112, true) || 1;
  const inter = view.getFloat32(116, true);
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i++)
    if (view.getInt16(off + 2 * i, true) * slope + inter >= hu) out[i] = 1;
  return out;
}
const A = over(REFERENCE_HU);
const B = over(150);
const I4 = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];

const keep = (ids: string[], caseId: string, limits?: { cases?: number; bytes?: number }) =>
  keepCaseMasks(
    ids,
    {
      caseId,
      image: new File([CT], `${caseId}.nii`),
      dims: DIMS,
      affineRas: I4,
      models: [
        { id: 'A@1', name: 'A', mask: A, names: { 1: 'bone' } },
        { id: 'B@1', name: 'B', mask: B, names: { 1: 'bone' } },
      ],
    },
    limits
  );

describe('kept case masks (#155)', () => {
  beforeEach(() => clearCaseMasks());

  it('lets the oldest cases go past a byte limit, not only past a case count', async () => {
    await keep(['a1', 'a2'], 'one');
    const size = caseMasksFor(['a1'])!.models.reduce((n, m) => n + m.labels.byteLength, 0);
    expect(size).toBeGreaterThan(0);
    // Room for two cases' masks, not three.
    const bytes = size * 2 + 1;
    await keep(['b1', 'b2'], 'two', { bytes });
    expect(caseMasksFor(['a1'])?.caseId).toBe('one');
    await keep(['c1', 'c2'], 'three', { bytes });
    expect(caseMasksFor(['a1', 'a2'])).toBeNull();
    expect(caseMasksFor(['b2'])?.caseId).toBe('two');
    expect(caseMasksFor(['c1'])?.caseId).toBe('three');
    // A count limit still applies on its own.
    await keep(['d1'], 'four', { cases: 2 });
    expect(caseMasksFor(['b1'])).toBeNull();
    expect(caseMasksFor(['c1', 'd1'])?.caseId).toBe('three');
  });

  it('forgets every case when the profile changes', async () => {
    await keep(['p1'], 'one');
    clearCaseMasks();
    expect(caseMasksFor(['p1'])).toBeNull();
  });

  it('forgets the cases of a deleted comparison, and only those', async () => {
    await keep(['x1', 'x2'], 'one');
    await keep(['y1'], 'two');
    forgetCaseMasks(['x1']);
    // Still pointed at by x2 (another comparison of the same results).
    expect(caseMasksFor(['x2'])?.caseId).toBe('one');
    expect(caseMasksFor(['x1'])).toBeNull();
    forgetCaseMasks(['x2']);
    expect(caseMasksFor(['x2'])).toBeNull();
    expect(caseMasksFor(['y1'])?.caseId).toBe('two');
  });
});

const comparison = (name: string, recordIds: string[]): NewComparison => ({
  name,
  type: 'segmentation',
  source: 'images',
  models: [
    { id: 'A@1', name: 'A' },
    { id: 'B@1', name: 'B' },
  ],
  cases: 1,
  dataset: 'batch (1 image)',
  results: { store: 'benchmark-records', recordIds },
});
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('kept case masks and the comparison store (#155)', () => {
  beforeEach(() => {
    clearCaseMasks();
    setComparisonStorage(memoryKV());
  });

  it('deleting a comparison lets its cases go, but not those another comparison lists', async () => {
    useBenchmarkStore.getState().setCurrentProfile('masks-a');
    const stop = followActiveProfile();
    await settle();
    await keep(['r1', 'r2'], 'one');
    await keep(['r3', 'r4'], 'two');
    const first = await useComparisonStore
      .getState()
      .create(comparison('First', ['r1', 'r2', 'r3', 'r4']));
    await useComparisonStore.getState().create(comparison('Second', ['r3', 'r4']));
    await useComparisonStore.getState().remove(first.id);
    expect(caseMasksFor(['r1', 'r2'])).toBeNull();
    expect(caseMasksFor(['r3'])?.caseId).toBe('two');
    stop();
  });
});
