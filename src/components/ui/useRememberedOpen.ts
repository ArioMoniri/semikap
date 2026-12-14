import { useState } from 'react';
import { readOptionsOpen, writeOptionsOpen } from '../../lib/ui/options-summary';

/**
 * Open state remembered per panel and per profile. Switching profile reads
 * that profile's own choice (no effect: the value is derived during render).
 */
export function useRememberedOpen(
  panel: string,
  profileId: string | null
): { value: boolean; set(open: boolean): void } {
  const [state, setState] = useState(() => ({
    profileId,
    open: readOptionsOpen(panel, profileId),
  }));
  const value = state.profileId === profileId ? state.open : readOptionsOpen(panel, profileId);
  return {
    value,
    set(open: boolean) {
      setState({ profileId, open });
      writeOptionsOpen(panel, profileId, open);
    },
  };
}
