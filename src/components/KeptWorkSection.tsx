import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { savedWork, savedWorkBytes, type SavedWork } from '../lib/state/saved-work';
import { discardRestoreOffer, useRestoreOffer } from '../lib/ohif/work-restore';
import { formatBytes } from '../lib/ui/format';
import { Button } from './ui/Button';

/**
 * Settings › Storage › Unsaved masks: the copy of masks not yet exported that
 * is kept on this computer for "Restore your work" (#152), its size, and a
 * way to remove it.
 */
export function KeptWorkSection() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  // Read again when the open study's masks change (they are kept a moment later) or the offer goes.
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

  if (!kept) {
    return (
      <p className="text-body-sm text-muted" data-testid="kept-work">
        No unsaved masks are kept. Masks you have not exported on an example or a public archive study are kept here until you
        export them, so a reload or a crash does not lose them.
      </p>
    );
  }
  const n = kept.work.segmentations.length;
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-2" data-testid="kept-work">
      <span className="min-w-0 flex-1 text-body text-fg">
        {n === 1 ? '1 mask' : `${n} masks`} on {kept.work.name}, not exported · {formatBytes(kept.bytes)}
      </span>
      <Button
        size="xs"
        variant="outline"
        onClick={() => void discardRestoreOffer({ profileId }).then(refresh)}
      >
        Remove
      </Button>
    </div>
  );
}
