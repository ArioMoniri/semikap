/**
 * Readers vs AI: the profile's imported tables of reads (lib/benchmark/reads.ts),
 * read again when one is added. Null until read for this profile.
 */

import { useEffect, useState } from 'react';
import { listReads, READS_EVENT, type ReadsTable } from '../../lib/benchmark/reads';

export function useReads(profileId: string | null): ReadsTable[] | null {
  const [state, setState] = useState<{ profileId: string | null; list: ReadsTable[] } | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      if (!profileId) return setState({ profileId, list: [] });
      void listReads(profileId)
        .catch(() => [])
        .then((list) => live && setState({ profileId, list }));
    };
    read();
    const onSaved = (e: Event) => {
      if ((e as CustomEvent<string>).detail === profileId) read();
    };
    globalThis.addEventListener(READS_EVENT, onSaved);
    return () => {
      live = false;
      globalThis.removeEventListener(READS_EVENT, onSaved);
    };
  }, [profileId]);
  return state && state.profileId === profileId ? state.list : null;
}
