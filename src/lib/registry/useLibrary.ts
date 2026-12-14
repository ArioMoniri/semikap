import { useEffect, useMemo, useState } from 'react';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { listCachedModels, loadCachedModel, type CachedModelMeta } from '../fs/opfs';
import { listFoundationRegistry } from './catalog';
import { librarySizes, libraryModels, migrateCachedModels, type LibraryModel } from './library';
import { listPathologyRegistry } from './pathology-models';
import { listRegistry } from './registry';

/** Profiles whose cached models were added to the registry in this session. */
const migrated = new Set<string>();

/**
 * The active profile's Library (lib/registry/library.ts), re-read whenever
 * the benchmark store ticks (a model added, loaded or removed). On the first
 * read per profile and session, the models kept in browser storage that the
 * registry does not list yet (the old "Cached models") are checked and added.
 * `sizes` maps a model's hash to the size of its kept file; `stored` says
 * which hashes have their file in this browser.
 */
export function useLibrary(): { models: LibraryModel[]; sizes: ReadonlyMap<string, number>; ready: boolean } {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const tick = useBenchmarkStore((s) => s.tick);
  const bump = useBenchmarkStore((s) => s.bump);
  const [cached, setCached] = useState<CachedModelMeta[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listCachedModels()
      .catch(() => [] as CachedModelMeta[])
      .then(async (list) => {
        if (cancelled) return;
        setCached(list);
        if (!profileId || migrated.has(profileId)) return;
        migrated.add(profileId);
        const added = await migrateCachedModels(profileId, list, async (hash) => (await loadCachedModel(hash))?.bytes ?? null);
        if (added > 0 && !cancelled) bump();
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, tick, bump]);

  const models = useMemo(
    () =>
      profileId
        ? libraryModels({
            registry: listRegistry(profileId),
            pathology: listPathologyRegistry(profileId),
            foundation: listFoundationRegistry(profileId),
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on every tick
    [profileId, tick]
  );
  const sizes = useMemo(
    () => librarySizes(profileId ? listRegistry(profileId) : [], cached ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on every tick
    [cached, profileId, tick]
  );
  return { models, sizes, ready: cached !== null };
}
