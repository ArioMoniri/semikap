/**
 * What happens to the workspace when the active profile changes.
 *
 * Profiles share one browser, and often one workstation: the next user must
 * not find the previous user's study in the viewer, their model loaded and
 * ready to run, their last result or their error messages. On every profile
 * change (switch, new profile, sign-out, deleting the active profile) the
 * study is closed and the viewer emptied, the model is unloaded and the run
 * state is cleared. The menu asks first when segmentations would be lost
 * (`confirmCloseStudy`).
 *
 * The next profile's own state is then shown: its recent files, its label
 * schema, Hugging Face token and reader range, and its foundation-model settings and last
 * embeddings. Foundation models loaded in the worker are unloaded, like the
 * radiology model.
 *
 * Started once from main.tsx.
 */

import { closeViewerStudy } from '../ohif/session';
import { clearCaseMasks } from '../benchmark/case-masks';
import { startedFoundationRuntime } from '../foundation/runtime';
import { useFoundationStore } from '../foundation/store';
import { useBenchmarkStore } from './benchmarkStore';
import { useLabelSchemaStore } from '../labels/store';
import { useHfTokenStore } from './hf-token';
import { useAppStore } from './store';

/** Close the study, empty the viewer and unload the model and its results. */
export function resetForProfileSwitch(): void {
  closeViewerStudy();
  // The images and masks kept for "Open in Review" are the previous profile's.
  clearCaseMasks();
  const s = useAppStore.getState();
  s.setModel(null);
  s.setResult(null);
  s.setRunMeta(null);
  s.setSegmentations([]);
  s.clearErrors();
  useAppStore.setState({ progress: { active: false, stage: 'idle', fraction: 0 } });
}

/** Show a profile's recent files and foundation state; unload the foundation models of the previous one. */
function showProfileState(profileId: string | null): void {
  useAppStore.getState().showRecentFilesOf(profileId);
  useLabelSchemaStore.getState().showProfile(profileId);
  useHfTokenStore.getState().showProfile(profileId);
  void useBenchmarkStore.getState().showReaderCasesOf(profileId);
  const dropped = useFoundationStore.getState().showProfile(profileId);
  const runtime = dropped.length > 0 ? startedFoundationRuntime() : null;
  for (const m of dropped) {
    runtime?.unload(m.id).catch((e: unknown) => console.warn(`[TAMIAS] Could not unload ${m.label}:`, e));
  }
}

/**
 * Show the active profile's state now, then reset the workspace and show the
 * next profile's state whenever the active profile changes. Returns an
 * unsubscribe function.
 */
export function startProfileSwitchReset(): () => void {
  showProfileState(useBenchmarkStore.getState().currentProfileId);
  return useBenchmarkStore.subscribe((s, prev) => {
    if (s.currentProfileId === prev.currentProfileId) return;
    resetForProfileSwitch();
    showProfileState(s.currentProfileId);
  });
}
