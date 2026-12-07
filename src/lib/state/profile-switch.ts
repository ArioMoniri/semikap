/**
 * What happens to the radiology workspace when the active profile changes.
 *
 * Profiles share one browser, and often one workstation: the next user must
 * not find the previous user's study in the viewer, their model loaded and
 * ready to run, their last result or their error messages. On every profile
 * change (switch, new profile, sign-out, deleting the active profile) the
 * study is closed and the viewer emptied, the model is unloaded and the run
 * state is cleared. The menu asks first when segmentations would be lost
 * (`confirmCloseStudy`).
 *
 * Started once from main.tsx.
 */

import { closeViewerStudy } from '../ohif/session';
import { useBenchmarkStore } from './benchmarkStore';
import { useAppStore } from './store';

/** Close the study, empty the viewer and unload the model and its results. */
export function resetForProfileSwitch(): void {
  closeViewerStudy();
  const s = useAppStore.getState();
  s.setModel(null);
  s.setResult(null);
  s.setRunMeta(null);
  s.setSegmentations([]);
  s.clearErrors();
  useAppStore.setState({ progress: { active: false, stage: 'idle', fraction: 0 } });
}

/** Reset the workspace whenever the active profile changes. Returns an unsubscribe function. */
export function startProfileSwitchReset(): () => void {
  return useBenchmarkStore.subscribe((s, prev) => {
    if (s.currentProfileId !== prev.currentProfileId) resetForProfileSwitch();
  });
}
