import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { savedWork, savedWorkBytes, type SavedWork } from '../lib/state/saved-work';
import { discardRestoreOffer, useRestoreOffer } from '../lib/ohif/work-restore';

/**
 * The copy of masks not yet exported that this computer keeps for "Restore
 * your work" (#152), with its size on disk, for Settings › Storage › Files.
 * Read again when the open study's masks change (they are kept a moment
 * later) and when the offer is restored or discarded.
 */
export function useKeptWork(): { kept: { work: SavedWork; bytes: number } | null; remove(): Promise<void> } {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const segmentations = useAppStore((s) => s.segmentations);
  const offer = useRestoreOffer((s) => s.offer);
  const [kept, setKept] = useState<{ work: SavedWork; bytes: number } | null>(null);

  const refresh = useCallback(async () => {
    const work = await savedWork(profileId).catch(() => null);
    setKept(work ? { work, bytes: await savedWorkBytes(profileId).catch(() => 0) } : null);
  }, [profileId]);

  useEffect(() => {
    void refresh();
    const t = window.setTimeout(() => void refresh(), 1500);
    return () => window.clearTimeout(t);
  }, [refresh, segmentations, offer]);

  const remove = useCallback(async () => {
    await discardRestoreOffer({ profileId });
    await refresh();
  }, [profileId, refresh]);
  return { kept, remove };
}
