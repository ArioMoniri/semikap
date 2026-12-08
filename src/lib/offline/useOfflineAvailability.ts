import { useCallback, useEffect, useState } from 'react';
import { isTauri } from '../desktop/updater';
import {
  PACK_PARTS,
  cacheStorageLookup,
  loadOfflinePack,
  packParts,
  type OfflinePack,
  type PackPart,
  type PackStatus,
  type PartBytes,
} from './assets';

export type OfflineAvailability =
  | { kind: 'checking' }
  /** The desktop app ships every file. */
  | { kind: 'desktop' }
  /** No service worker in this window (private window, blocked, or a dev server). */
  | { kind: 'unsupported' }
  /** `remaining`: bytes of the pack not yet kept in this browser; `parts`: bytes kept per part. */
  | { kind: 'ready'; pack: OfflinePack; status: PackStatus; remaining: number; parts: Record<PackPart, PartBytes> };

const CONTROL_WAIT_MS = 10_000;

/** True once a service worker controls this page; false if none does within `ms`. */
function serviceWorkerControl(ms: number): Promise<boolean> {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw) return Promise.resolve(false);
  if (sw.controller) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      window.clearTimeout(timer);
      sw.removeEventListener('controllerchange', onChange);
      resolve(v);
    };
    const onChange = () => done(!!sw.controller);
    const timer = window.setTimeout(() => done(!!sw.controller), ms);
    sw.addEventListener('controllerchange', onChange);
  });
}

/** What of the viewer and model runtime is cached for offline use. */
export function useOfflineAvailability(): [OfflineAvailability, () => Promise<void>] {
  const [state, setState] = useState<OfflineAvailability>({ kind: 'checking' });
  const refresh = useCallback(async () => {
    if (isTauri()) return setState({ kind: 'desktop' });
    const lookup = cacheStorageLookup();
    // On a first visit the service worker takes control a moment after the page loads.
    const controlled = lookup ? await serviceWorkerControl(CONTROL_WAIT_MS) : false;
    const pack = controlled ? await loadOfflinePack() : null;
    if (!lookup || !pack) return setState({ kind: 'unsupported' });
    try {
      const parts = await packParts(pack, lookup);
      const status = { viewer: false, runtime: false, foundation: false };
      for (const p of PACK_PARTS) status[p] = parts[p].kept >= parts[p].total;
      const remaining = PACK_PARTS.reduce((s, p) => s + parts[p].total - parts[p].kept, 0);
      setState({ kind: 'ready', pack, status, remaining, parts });
    } catch {
      setState({ kind: 'unsupported' });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return [state, refresh];
}

export const allOffline = (s: PackStatus): boolean => PACK_PARTS.every((p) => s[p]);

