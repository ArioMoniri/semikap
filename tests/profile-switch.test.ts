import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Switching profiles must not leak the previous user's study, model or
 * results to the next one (shared workstations). The OHIF bridge is faked.
 */
const fake = vi.hoisted(() => ({ cleared: 0 }));
vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: {
    clearViewer: () => void fake.cleared++,
    isOpening: () => false,
  },
}));

const { useAppStore } = await import('../src/lib/state/store');
const { useBenchmarkStore } = await import('../src/lib/state/benchmarkStore');
const { startProfileSwitchReset, resetForProfileSwitch } =
  await import('../src/lib/state/profile-switch');
const { caseMasksFor, keepCaseMasks } = await import('../src/lib/benchmark/case-masks');

const volume = {
  name: 'CT_AVM.nii.gz',
  source: null,
  sourceFormat: 'nifti',
  origin: 'local',
  studyInstanceUID: 'ST',
  seriesInstanceUID: 'SE',
  displaySetInstanceUID: 'DS',
  meta: { dims: [1, 1, 1], spacing: [1, 1, 1], origin: [0, 0, 0], dtype: 'int16' },
} as never;
const model = {
  source: { name: 'm.onnx', bytes: new Uint8Array(1) },
  bytes: new Uint8Array(1),
  hash: 'h',
  manifest: { name: 'Intensity-Threshold-Test' },
} as never;

function loadEverything() {
  const s = useAppStore.getState();
  s.setVolume(volume);
  s.setModel(model);
  s.setResult({
    mask: new Uint8Array(1),
    dims: [1, 1, 1],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    labelCounts: {},
    elapsedMs: 1,
  } as never);
  s.setSegmentations([
    { segmentationId: 'seg1', label: 'x', segments: [], displaySetInstanceUID: 'DS' },
  ]);
  s.pushError('Could not open the image: CT_AVM.nii.gz');
  s.setProgress({ active: false, stage: 'done', fraction: 1, message: 'on wasm in 1 s' });
}

describe('profile switch', () => {
  beforeEach(() => {
    fake.cleared = 0;
  });

  it('closes the study, empties the viewer and unloads the model', async () => {
    loadEverything();
    useAppStore
      .getState()
      .setReturnTo({
        href: '#/evaluate/cmp-a/summary',
        label: 'Back to comparison',
        study: 'CT_AVM.nii.gz',
      });
    const I4 = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    await keepCaseMasks(['rec-1'], {
      caseId: 'c',
      image: new File([new Uint8Array(1)], 'c.nii'),
      dims: [1, 1, 1],
      affineRas: I4,
      models: [],
    });
    resetForProfileSwitch();
    // The images and masks kept for Open in Review, and the way back, were the previous profile's.
    expect(caseMasksFor(['rec-1'])).toBeNull();
    expect(useAppStore.getState().returnTo).toBeNull();
    const s = useAppStore.getState();
    expect(s.volume).toBeNull();
    expect(s.model).toBeNull();
    expect(s.result).toBeNull();
    expect(s.segmentations).toEqual([]);
    expect(s.errors).toEqual([]);
    expect(s.progress.message).toBeUndefined();
    expect(fake.cleared).toBe(1);
  });

  it('runs whenever the active profile changes, and only then', () => {
    const off = startProfileSwitchReset();
    useBenchmarkStore.getState().setCurrentProfile('local-default');
    loadEverything();
    useBenchmarkStore.getState().bump();
    expect(useAppStore.getState().model).not.toBeNull();
    useBenchmarkStore.getState().setCurrentProfile('reader2-abc');
    expect(useAppStore.getState().model).toBeNull();
    expect(useAppStore.getState().volume).toBeNull();
    expect(fake.cleared).toBe(1);
    off();
  });

  it("drops the previous profile's benchmark records in the same update as the switch", () => {
    // Screens read records and the profile id together: for one render after
    // a switch they must never see the new id with the old profile's records.
    const seen: Array<{ id: string | null; records: number }> = [];
    useBenchmarkStore.getState().setCurrentProfile('local-default');
    useBenchmarkStore
      .getState()
      .setRecords([{ model: { name: 'A' } }, { model: { name: 'B' } }] as never);
    const off = useBenchmarkStore.subscribe((s) =>
      seen.push({ id: s.currentProfileId, records: s.records.length })
    );
    useBenchmarkStore.getState().setCurrentProfile('reader2-abc');
    off();
    expect(seen).toEqual([{ id: 'reader2-abc', records: 0 }]);
  });

  it('says when the new profile\'s records have been read: an empty list before that is not "none"', () => {
    useBenchmarkStore.getState().setCurrentProfile('local-default');
    expect(useBenchmarkStore.getState().recordsRead).toBe(false);
    useBenchmarkStore.getState().setRecords([]);
    expect(useBenchmarkStore.getState().recordsRead).toBe(true);
    useBenchmarkStore.getState().setCurrentProfile('reader2-abc');
    expect(useBenchmarkStore.getState().recordsRead).toBe(false);
  });
});
