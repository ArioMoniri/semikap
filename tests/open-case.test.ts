import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #155 review: "Open in Review" on a comparison's case. When the person
 * keeps the open study ("Open the new study?" answered Cancel), nothing is
 * added to it; when the case is already open, it is not opened again and its
 * masks are not added twice. The viewer and the open are faked; the masks
 * are tiny on purpose (the e2e spec opens the real chest CT).
 */
const fake = vi.hoisted(() => ({
  opened: true,
  opens: 0,
  segs: [] as {
    segmentationId: string;
    label: string;
    segments: never[];
    displaySetInstanceUID: string;
  }[],
}));

vi.mock('../src/lib/ohif/session', async () => {
  const { useAppStore } = await import('../src/lib/state/store');
  const openLocalStudy = async (files: { name: string }[]) => {
    fake.opens++;
    if (!fake.opened) return { opened: false, warnings: [] };
    // Opening replaces the study and its segmentations; the way back is cleared, as session.ts does.
    fake.segs = [];
    useAppStore.getState().setReturnTo(null);
    useAppStore
      .getState()
      .setVolume({ name: files[0]!.name, displaySetInstanceUID: 'DS' } as never);
    return { opened: true, warnings: [] };
  };
  return {
    openLocalStudy,
    openLocalFiles: async (files: { name: string }[]) => (await openLocalStudy(files)).warnings,
    ensureStudyDisplayed: async () => useAppStore.getState().volume,
  };
});
vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: {
    displaySetGeometry: async () => ({
      dims: [2, 1, 1],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    }),
    listSegmentations: () => fake.segs,
    writeLabelmap: async (input: { name: string }) => {
      const id = `seg-${fake.segs.length + 1}`;
      fake.segs.push({
        segmentationId: id,
        label: input.name,
        segments: [],
        displaySetInstanceUID: 'DS',
      });
      return id;
    },
  },
}));

(globalThis as { location?: { hash: string } }).location = { hash: '' };
const { useAppStore } = await import('../src/lib/state/store');
const { openCaseInReview } = await import('../src/lib/benchmark/open-case');
const { keepCaseMasks, caseMasksFor } = await import('../src/lib/benchmark/case-masks');

const I4 = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];
await keepCaseMasks(['r1'], {
  caseId: 'chest_ct',
  image: new File([new Uint8Array(4)], 'chest_ct.nii.gz'),
  dims: [2, 1, 1],
  affineRas: I4,
  models: [
    { id: 'A@1', name: 'Model A', mask: new Uint8Array([1, 0]), names: { 1: 'bone' } },
    { id: 'B@1', name: 'Model B', mask: new Uint8Array([0, 1]), names: { 1: 'bone' } },
  ],
});
const kept = caseMasksFor(['r1'])!;
const back = { href: '#/evaluate/cmp-a/summary', label: 'Back to comparison' };
const labels = () => fake.segs.map((s) => s.label).sort();

describe('Open in Review on a case (#155)', () => {
  beforeEach(() => {
    fake.opened = true;
    fake.opens = 0;
    fake.segs = [];
    useAppStore.getState().setReturnTo(null);
    useAppStore.getState().setVolume(null);
  });

  it('adds both masks once, and opening the open case again adds nothing', async () => {
    expect(await openCaseInReview(kept, back)).toBe(true);
    expect(labels()).toEqual(['Model A', 'Model B']);
    expect(useAppStore.getState().returnTo).toEqual({ ...back, study: 'chest_ct.nii.gz' });
    expect(await openCaseInReview(kept, back)).toBe(true);
    expect(fake.opens).toBe(1);
    expect(labels()).toEqual(['Model A', 'Model B']);
  });

  it('adds nothing when the person keeps the study that is open', async () => {
    // A study of the person's own, named like the case's image, with a segmentation.
    useAppStore
      .getState()
      .setVolume({ name: 'chest_ct.nii.gz', displaySetInstanceUID: 'DS' } as never);
    fake.segs = [
      { segmentationId: 'mine', label: 'My liver', segments: [], displaySetInstanceUID: 'DS' },
    ];
    fake.opened = false;
    expect(await openCaseInReview(kept, back)).toBe(false);
    expect(labels()).toEqual(['My liver']);
    expect(useAppStore.getState().returnTo).toBeNull();
  });

  it('opens the case again once another study was opened in between', async () => {
    await openCaseInReview(kept, back);
    // Another open (from Examples, say) clears the way back.
    useAppStore.getState().setReturnTo(null);
    expect(await openCaseInReview(kept, back)).toBe(true);
    expect(fake.opens).toBe(2);
    expect(labels()).toEqual(['Model A', 'Model B']);
  });
});
