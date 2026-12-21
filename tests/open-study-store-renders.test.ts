import { describe, expect, it } from 'vitest';
import { useAppStore } from '../src/lib/state/store';
import { nextTask } from '../src/lib/ohif/next-task';
import { loadRecentFiles } from '../src/lib/state/recent-files';

/**
 * Opening a study sets the store once (#240). What does not change must
 * keep the same object, so the views that show it do not render again in
 * the task that names the study, and the recent-files list is saved in a
 * later task.
 */
const volume = (name: string) =>
  ({
    name,
    origin: 'local',
    sourceFormat: 'nifti',
    seriesInstanceUID: `SE-${name}`,
    studyInstanceUID: 'ST',
    displaySetInstanceUID: `DS-${name}`,
    source: { name, bytes: new Uint8Array(4) },
    meta: { dims: [2, 2, 2], spacing: [1, 1, 1] },
  }) as never;

describe('setting the open study', () => {
  it('keeps an idle progress object, so what shows progress does not render again', () => {
    const s = useAppStore.getState();
    s.setVolume(null);
    s.setProgress({ active: false, stage: 'idle', fraction: 0 });
    const before = useAppStore.getState().progress;
    s.setVolume(volume('a.nii.gz'));
    expect(useAppStore.getState().progress).toBe(before);
  });

  it('still resets the progress a finished run left behind', () => {
    const s = useAppStore.getState();
    s.setProgress({ active: false, stage: 'done', fraction: 1 });
    s.setVolume(volume('b.nii.gz'));
    expect(useAppStore.getState().progress).toEqual({ active: false, stage: 'idle', fraction: 0 });
  });

  it('keeps the error list when there is nothing of that kind to clear', () => {
    const s = useAppStore.getState();
    s.clearErrors();
    s.pushError('model failed', { kind: 'run' } as never);
    const before = useAppStore.getState().errors;
    s.clearErrors('study');
    expect(useAppStore.getState().errors).toBe(before);
    s.pushError('study failed', { kind: 'study' });
    s.clearErrors('study');
    expect(useAppStore.getState().errors.map((e) => e.message)).toEqual(['model failed']);
  });

  it('adds the file to the recent files in the next task, not in the one that shows the study', async () => {
    const s = useAppStore.getState();
    await nextTask(); // the files the tests above opened
    s.clearRecentFiles();
    s.setVolume(volume('c.nii.gz'));
    expect(useAppStore.getState().recentFiles).toEqual([]);
    await nextTask();
    await nextTask();
    expect(useAppStore.getState().recentFiles.map((f) => f.name)).toEqual(['c.nii.gz']);
  });

  it('keeps a file opened just before a profile switch in the list of the profile it was opened in (#243 review)', async () => {
    const s = useAppStore.getState();
    await nextTask(); // the files the tests above opened
    for (const p of ['alice', 'bob']) {
      s.showRecentFilesOf(p);
      s.clearRecentFiles();
    }
    s.showRecentFilesOf('alice');
    s.setVolume(volume('alice-scan.nii.gz'));
    // A profile switch (lib/state/profile-switch.ts) closes the study and shows the next profile's list, in one go.
    s.setVolume(null);
    s.showRecentFilesOf('bob');
    await nextTask();
    await nextTask();
    expect(loadRecentFiles('bob').map((f) => f.name)).toEqual([]);
    expect(useAppStore.getState().recentFiles).toEqual([]);
    expect(loadRecentFiles('alice').map((f) => f.name)).toEqual(['alice-scan.nii.gz']);
  });
});
