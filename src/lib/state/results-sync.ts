/**
 * Results written in another tab of the same profile (issue #113): when that
 * tab says the active profile's results changed, read them again, so this tab
 * never shows or exports old results. Started once from main.tsx.
 */

import { listRecords, onRecordsChanged } from '../benchmark/store';
import { useBenchmarkStore } from './benchmarkStore';

export function startResultsSync(): () => void {
  return onRecordsChanged((profileId) => {
    if (useBenchmarkStore.getState().currentProfileId !== profileId) return;
    void listRecords(profileId).then((records) => {
      // A profile switch while reading wins.
      if (useBenchmarkStore.getState().currentProfileId === profileId) useBenchmarkStore.getState().setRecords(records);
    });
  });
}
