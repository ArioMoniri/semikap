import { describe, expect, it } from 'vitest';
import { useAppStore } from '../src/lib/state/store';

/**
 * Issue #157 (F-33): the Run tab said "Finished on wasm in 10.0 s" for the
 * study before, after another study was opened. The run status goes with
 * the series it was about; a run under way keeps its progress, and the same
 * series shown again (the viewer restarted) keeps what was said about it.
 */
const volume = (series: string) =>
  ({
    name: 'chest_ct.nii.gz',
    source: null,
    sourceFormat: 'nifti',
    origin: 'local',
    studyInstanceUID: 'ST',
    seriesInstanceUID: series,
    displaySetInstanceUID: `DS-${series}`,
    meta: { dims: [1, 1, 1], spacing: [1, 1, 1], origin: [0, 0, 0], dtype: 'int16' },
  }) as never;
const finished = { active: false, stage: 'done', fraction: 1, message: 'on wasm in 10.0 s' };

describe('run status and the open study', () => {
  it('is cleared when another series opens', () => {
    const s = useAppStore.getState();
    s.setVolume(volume('A'));
    s.setProgress(finished);
    s.setRunMeta({ provider: 'wasm' } as never);
    s.setVolume(volume('B'));
    expect(useAppStore.getState().progress).toEqual({ active: false, stage: 'idle', fraction: 0 });
    expect(useAppStore.getState().runMeta).toBeNull();
  });

  it('stays for the same series shown again, and while a run is under way', () => {
    const s = useAppStore.getState();
    s.setVolume(volume('A'));
    s.setProgress(finished);
    s.setVolume({ ...(volume('A') as object), displaySetInstanceUID: 'DS-again' } as never);
    expect(useAppStore.getState().progress).toMatchObject({ stage: 'done', message: 'on wasm in 10.0 s' });
    s.setProgress({ active: true, stage: 'reading image', fraction: -1 });
    s.setVolume(volume('C'));
    expect(useAppStore.getState().progress).toMatchObject({ active: true, stage: 'reading image' });
  });
});
