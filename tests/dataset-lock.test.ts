import { describe, expect, it } from 'vitest';
import type { DatasetManifest } from '../src/lib/datasets/manifest';
import { checkDatasetLock, computeDatasetLock, computeDatasetLockV2, verifyDatasetLock } from '../src/lib/datasets/lock';

/** Manifest with cases deliberately out of caseId order (b2 before a1). */
function makeDataset(): DatasetManifest {
  return {
    schema: 'tamias.dataset.v1',
    name: 'demo',
    task: 'segmentation',
    cases: [
      {
        caseId: 'b2',
        imageName: 'b.nii',
        groundTruthAvailable: false,
      },
      {
        caseId: 'a1',
        imageName: 'a.nii',
        referenceLabelName: 'a_seg.nii',
        groundTruthAvailable: true,
      },
    ],
  };
}

const HASHES: Record<string, string> = {
  'a.nii': 'aaa',
  'a_seg.nii': 'seg',
  'b.nii': 'bbb',
};

// Canonical JSON (caseId-sorted): [["a1","a.nii","a_seg.nii","aaa","seg"],["b2","b.nii","","bbb",""]]
const EXPECTED_FINGERPRINT =
  '22f3ffa70ffc05b668eac0995b54c3fd11ccaaef9fc484d732abce50dbd6f7d6';

describe('computeDatasetLock', () => {
  it('produces the hand-computed SHA-256 fingerprint and lock shape', async () => {
    const lock = await computeDatasetLock(makeDataset(), HASHES, '2026-07-12T00:00:00Z');
    expect(lock).toEqual({
      schema: 'tamias.datasetlock.v1',
      datasetName: 'demo',
      caseCount: 2,
      fingerprint: EXPECTED_FINGERPRINT,
      lockedAt: '2026-07-12T00:00:00Z',
    });
  });

  it('is order-independent: reordered cases yield the same fingerprint', async () => {
    const ds = makeDataset();
    const reordered: DatasetManifest = { ...ds, cases: [ds.cases[1]!, ds.cases[0]!] };
    const a = await computeDatasetLock(ds, HASHES, 't1');
    const b = await computeDatasetLock(reordered, HASHES, 't2');
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).toBe(EXPECTED_FINGERPRINT);
  });
});

describe('verifyDatasetLock', () => {
  it('verifies true for identical inputs', async () => {
    const ds = makeDataset();
    const lock = await computeDatasetLock(ds, HASHES, 'now');
    expect(await verifyDatasetLock(ds, HASHES, lock)).toBe(true);
  });

  it('verifies false when a file hash changes', async () => {
    const ds = makeDataset();
    const lock = await computeDatasetLock(ds, HASHES, 'now');
    const tampered: Record<string, string> = { ...HASHES, 'a.nii': 'zzz' };
    expect(tampered['a.nii']).not.toBe(HASHES['a.nii']);
    expect(await verifyDatasetLock(ds, tampered, lock)).toBe(false);
  });

  it('verifies false when the case count changes', async () => {
    const ds = makeDataset();
    const lock = await computeDatasetLock(ds, HASHES, 'now');
    const fewer: DatasetManifest = { ...ds, cases: [ds.cases[0]!] };
    expect(await verifyDatasetLock(fewer, HASHES, lock)).toBe(false);
  });
});

describe('computeDatasetLockV2', () => {
  // Expected hashes computed independently with Python hashlib over the same canonical JSON
  // (scratch script, json.dumps with separators=(',', ':')).
  it('hashes the case list, the labels and the whole set', async () => {
    const lock = await computeDatasetLockV2(makeDataset(), HASHES, '2026-07-12T00:00:00Z');
    expect(lock).toEqual({
      schema: 'tamias.datasetlock.v2',
      datasetName: 'demo',
      task: 'segmentation',
      caseCount: 2,
      caseListSha256: '9ad54e3fd3139b917d1b0676cf4b7aad7a718aa0703da41afebf66e488799ff3',
      labelsSha256: '26940d03cab62d2b81c65d1d92b7910090f372b814eae650be1dc23a337a7b8e',
      fingerprint: '8aa81ba14ef8e6f6cfc106405e3a8bbfcfe80df13d0cebd31dc32cbdc225e731',
      lockedAt: '2026-07-12T00:00:00Z',
    });
  });

  const cls = (label: 0 | 1): DatasetManifest => ({
    schema: 'tamias.dataset.v1',
    name: 'cxr',
    task: 'classification',
    cases: [
      { caseId: 'x', imageName: 'x.png', referenceClass: label, groundTruthAvailable: true },
      { caseId: 'y', imageName: 'y.png', referenceClass: 0, groundTruthAvailable: true },
    ],
  });

  it('catches a relabelled classification case, which a v1 lock does not', async () => {
    const v1 = await computeDatasetLock(cls(1), {}, 't');
    expect(await verifyDatasetLock(cls(0), {}, v1)).toBe(true);
    const v2 = await computeDatasetLockV2(cls(1), {}, 't');
    expect(await verifyDatasetLock(cls(1), {}, v2)).toBe(true);
    expect(await checkDatasetLock(cls(0), {}, v2)).toEqual({ ok: false, changed: ['labels'] });
  });

  it('says whether the case list or an image file changed', async () => {
    const v2 = await computeDatasetLockV2(makeDataset(), HASHES, 't');
    const fewer = { ...makeDataset(), cases: makeDataset().cases.slice(0, 1) };
    expect((await checkDatasetLock(fewer, HASHES, v2)).changed).toContain('cases');
    expect(await checkDatasetLock(makeDataset(), { ...HASHES, 'b.nii': 'changed' }, v2)).toEqual({ ok: false, changed: ['files'] });
  });
});

describe('computeDatasetLockV2 input checks', () => {
  it('rejects duplicate case ids, naming them', async () => {
    const dup: DatasetManifest = {
      ...makeDataset(),
      cases: [...makeDataset().cases, { ...makeDataset().cases[0]!, imageName: 'other.nii' }],
    };
    const id = makeDataset().cases[0]!.caseId;
    await expect(computeDatasetLockV2(dup, HASHES, 't')).rejects.toThrow(new RegExp(`duplicate case id.*${id}`, 'i'));
  });
});
