import { useEffect, useSyncExternalStore } from 'react';
import { isTauri } from '../desktop/updater';
import {
  PACK_PARTS,
  cacheStorageLookup,
  packParts,
  sessionPack,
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

/** No worker took control in the first wait: later checks do not wait again. */
let controlWaited = false;

async function check(): Promise<OfflineAvailability> {
  if (isTauri()) return { kind: 'desktop' };
  const lookup = cacheStorageLookup();
  // The pack list is read once per page, and asked for now, while the page is still loading: not
  // when the service worker takes control a moment later, nor again on each check (sessionPack).
  const reading = lookup ? sessionPack() : null;
  // On a first visit the service worker takes control a moment after the page loads.
  const controlled = lookup ? await serviceWorkerControl(controlWaited ? 0 : CONTROL_WAIT_MS) : false;
  controlWaited = true;
  const pack = controlled && reading ? await reading : null;
  if (!lookup || !pack) return { kind: 'unsupported' };
  try {
    const parts = await packParts(pack, lookup);
    const status = { viewer: false, runtime: false, foundation: false };
    for (const p of PACK_PARTS) status[p] = parts[p].kept >= parts[p].total;
    const remaining = PACK_PARTS.reduce((s, p) => s + parts[p].total - parts[p].kept, 0);
    return { kind: 'ready', pack, status, remaining, parts };
  } catch {
    return { kind: 'unsupported' };
  }
}

/**
 * One answer for the whole page: Settings › Storage and the status bar's
 * "Offline use" item read the same state, so they cannot disagree, and a
 * download finished in Settings shows in the status bar at once.
 */
let shared: OfflineAvailability = { kind: 'checking' };
const watchers = new Set<() => void>();
let last: Promise<void> = Promise.resolve();

/** Check again. Runs after any check already under way, so its answer is never an older one. */
export function refreshShared(): Promise<void> {
  last = last.then(async () => {
    shared = await check();
    for (const w of [...watchers]) w();
  });
  return last;
}

function watch(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => watchers.delete(onChange);
}

const current = () => shared;

/** What of the viewer and model runtime is cached for offline use. */
export function useOfflineAvailability(): [OfflineAvailability, () => Promise<void>] {
  const state = useSyncExternalStore(watch, current, current);
  useEffect(() => {
    void refreshShared();
  }, []);
  return [state, refreshShared];
}

export const allOffline = (s: PackStatus): boolean => PACK_PARTS.every((p) => s[p]);

