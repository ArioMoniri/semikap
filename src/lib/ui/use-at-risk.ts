import { useAppStore } from '../state/store';
import { ohifBridge } from '../ohif/instance';
import { useNotices } from './notice-store';
import type { AtRisk } from './notices';

/**
 * What is open or under way now, read when the caller draws (M3, N1): what a
 * reload or a restart for an update would close. Used by the status bar's
 * update dialog, the update banner and the update page.
 */
export function useAtRisk(): AtRisk {
  const studyOpen = useAppStore((s) => s.volume !== null);
  const segmentations = useAppStore((s) => s.segmentations.length);
  const taskRunning = useAppStore((s) => s.progress.active);
  const slideWork = useNotices((s) => s.slideWork);
  return {
    studyOpen,
    segmentations,
    measurements: studyOpen ? ohifBridge.listMeasurements().length : 0,
    taskRunning,
    slideWork: slideWork?.() ?? false,
  };
}
