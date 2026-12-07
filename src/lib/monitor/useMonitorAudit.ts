/**
 * React glue for the monitoring audit log: loads the active profile's chain,
 * verifies it, and appends events through the shared store
 * (`src/lib/state/audit-store.ts`). Local only.
 */

import { useCallback, useEffect, useState } from 'react';
import { monitorAuditStore } from '../state/audit-store';
import { verifyAuditLog, type AuditEvent, type AuditRecord, type AuditVerification } from './audit-log';

export interface MonitorAudit {
  /** The chain, oldest first; null while it is being read. */
  log: AuditRecord[] | null;
  verification: AuditVerification | null;
  /** False when the log lives in memory for this session only. */
  persistent: boolean;
  /** Append events (or events decided from the current log) and refresh. */
  append(events: readonly AuditEvent[] | ((log: readonly AuditRecord[]) => readonly AuditEvent[])): Promise<void>;
}

export function useMonitorAudit(profileId: string): MonitorAudit {
  const store = monitorAuditStore();
  const [state, setState] = useState<{ profileId: string; log: AuditRecord[]; verification: AuditVerification } | null>(null);
  const [persistent, setPersistent] = useState(true);

  const refresh = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const log = await store.load(profileId);
      const verification = await verifyAuditLog(log);
      if (!isCurrent()) return;
      setState({ profileId, log, verification });
      setPersistent(store.persistent(profileId));
    },
    [profileId, store],
  );

  useEffect(() => {
    let cancelled = false;
    void refresh(() => !cancelled);
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const append = useCallback<MonitorAudit['append']>(
    async (events) => {
      try {
        await store.append(profileId, events);
      } catch (e) {
        console.warn('[TAMIAS] Monitoring audit log: append failed', e);
      }
      await refresh();
    },
    [profileId, refresh, store],
  );

  const own = state && state.profileId === profileId ? state : null;
  return { log: own?.log ?? null, verification: own?.verification ?? null, persistent, append };
}
