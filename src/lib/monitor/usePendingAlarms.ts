/**
 * Stop-rule alarms of a profile that wait for a decision: the cheap read
 * behind the rail's warning dot on Monitor (a count) and Home's alert card
 * (a row per rule). It reads the profile's monitoring audit log (local
 * IndexedDB) once, and again after every append (`MONITOR_AUDIT_EVENT`).
 * Nothing leaves the device.
 */

import { useEffect, useState } from 'react';
import type { AuditRecord } from './audit-log';
import { MONITOR_AUDIT_EVENT, monitorAuditStore } from '../state/audit-store';
import { pendingAlarmSummaries, pendingStopRules, type PendingAlarmSummary } from '../ui/getting-started';

/** `read` applied to `profileId`'s audit log; null until it has been read (and with no profile). */
function useAuditRead<T>(profileId: string | null, read: (log: readonly AuditRecord[]) => T, onError: T): T | null {
  const [state, setState] = useState<{ profileId: string; value: T } | null>(null);
  useEffect(() => {
    if (!profileId) return;
    let cancelled = false;
    let reads = 0;
    const load = () => {
      const n = ++reads;
      void monitorAuditStore()
        .load(profileId)
        .then(read)
        // A read that fails counts as nothing waiting.
        .catch(() => onError)
        .then((value) => {
          if (!cancelled && n === reads) setState({ profileId, value });
        });
    };
    const onAppend = (e: Event) => {
      if ((e as CustomEvent<string>).detail === profileId) load();
    };
    load();
    window.addEventListener(MONITOR_AUDIT_EVENT, onAppend);
    return () => {
      cancelled = true;
      window.removeEventListener(MONITOR_AUDIT_EVENT, onAppend);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` and `onError` are module constants at each call site
  }, [profileId]);
  return state && state.profileId === profileId ? state.value : null;
}

/** How many alarms wait for `profileId`; null until it has been read (and with no profile). */
export function usePendingAlarms(profileId: string | null): number | null {
  return useAuditRead(profileId, pendingStopRules, 0);
}

type Summaries = { rows: PendingAlarmSummary[]; more: number; total: number };
const NONE: Summaries = { rows: [], more: 0, total: 0 };
const summaries = (log: readonly AuditRecord[]): Summaries => pendingAlarmSummaries(log);

/** Home's alert card: the waiting alarms, one row per rule, at most 3, and how many more. */
export function usePendingAlarmSummaries(profileId: string | null): Summaries | null {
  return useAuditRead(profileId, summaries, NONE);
}
