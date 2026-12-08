/**
 * How many stop-rule alarms of a profile wait for a decision: the cheap read
 * behind the rail's warning dot on Monitor and Home's alert card. It reads
 * the profile's monitoring audit log (local IndexedDB) once, and again after
 * every append (`MONITOR_AUDIT_EVENT`). Nothing leaves the device.
 */

import { useEffect, useState } from 'react';
import { MONITOR_AUDIT_EVENT, monitorAuditStore } from '../state/audit-store';
import { pendingStopRules } from '../ui/getting-started';

/** The count for `profileId`; null until it has been read (and with no profile). */
export function usePendingAlarms(profileId: string | null): number | null {
  const [state, setState] = useState<{ profileId: string; count: number } | null>(null);
  useEffect(() => {
    if (!profileId) return;
    let cancelled = false;
    let reads = 0;
    const read = () => {
      const n = ++reads;
      void monitorAuditStore()
        .load(profileId)
        .then(pendingStopRules)
        // A read that fails counts as nothing waiting.
        .catch(() => 0)
        .then((count) => {
          if (!cancelled && n === reads) setState({ profileId, count });
        });
    };
    const onAppend = (e: Event) => {
      if ((e as CustomEvent<string>).detail === profileId) read();
    };
    read();
    window.addEventListener(MONITOR_AUDIT_EVENT, onAppend);
    return () => {
      cancelled = true;
      window.removeEventListener(MONITOR_AUDIT_EVENT, onAppend);
    };
  }, [profileId]);
  return state && state.profileId === profileId ? state.count : null;
}
