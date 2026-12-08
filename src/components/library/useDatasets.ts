/**
 * The profile's Library datasets (lib/datasets/store.ts), read again whenever
 * they change. Library › Datasets, New comparison's step 2, a comparison's
 * Details and the reports read them through this one hook.
 */

import { useEffect, useState } from 'react';
import { DATASETS_EVENT, readDatasets, type DatasetEntry } from '../../lib/datasets/store';

/** `ready`: the list has been read for this profile. `unreadable`: an older saved dataset could not be read. */
export function useDatasets(profileId: string | null): {
  list: DatasetEntry[];
  ready: boolean;
  unreadable: boolean;
} {
  const [state, setState] = useState<{
    profileId: string | null;
    list: DatasetEntry[];
    unreadable: boolean;
  } | null>(null);
  useEffect(() => {
    if (!profileId) return;
    let live = true;
    const read = () =>
      void readDatasets(profileId)
        .catch(() => ({ datasets: [], unreadableLegacy: false }))
        .then(
          (r) => live && setState({ profileId, list: r.datasets, unreadable: r.unreadableLegacy })
        );
    read();
    globalThis.addEventListener(DATASETS_EVENT, read);
    return () => {
      live = false;
      globalThis.removeEventListener(DATASETS_EVENT, read);
    };
  }, [profileId]);
  // No profile: nothing to read, and nothing is waited for.
  const ready = !profileId || (!!state && state.profileId === profileId);
  return {
    list: state && state.profileId === profileId ? state.list : [],
    ready,
    unreadable: !!state && state.profileId === profileId && state.unreadable,
  };
}
