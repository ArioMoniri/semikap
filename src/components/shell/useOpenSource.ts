import { useCallback, useState } from 'react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { readOpenSource, writeOpenSource, type OpenSource } from '../../lib/ui/open-source';

/**
 * The data source of Review › Radiology › Open, remembered per profile.
 * `asked` is a source something just asked for (a command, a recent file): it
 * wins over the remembered one. Switching profile shows that profile's own
 * choice (derived during render, so not even one render shows the other's).
 */
export function useOpenSource(asked: () => OpenSource | null): [OpenSource, (s: OpenSource) => void] {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [held, setHeld] = useState(() => ({ profileId, source: asked() ?? readOpenSource(profileId) }));
  const source = held.profileId === profileId ? held.source : readOpenSource(profileId);
  const set = useCallback((s: OpenSource) => {
    const id = useBenchmarkStore.getState().currentProfileId;
    setHeld({ profileId: id, source: s });
    writeOpenSource(id, s);
  }, []);
  return [source, set];
}
