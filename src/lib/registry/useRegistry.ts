import { useEffect, useState } from 'react';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { listRegistry, type RegistryEntry } from './registry';

/** The active profile's model registry; re-read whenever the store ticks. */
export function useRegistry(): RegistryEntry[] {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const tick = useBenchmarkStore((s) => s.tick);
  const [entries, setEntries] = useState<RegistryEntry[]>([]);
  useEffect(() => {
    setEntries(profileId ? listRegistry(profileId) : []);
  }, [profileId, tick]);
  return entries;
}
