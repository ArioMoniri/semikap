/**
 * The page's one "Save everything for a demo" run (lib/offline/demo-pack.ts),
 * as a store: Settings › Storage and the examples' "Manage downloads" show the
 * same list, and the status bar's "Offline use" item the same percentage.
 */
import { create } from 'zustand';
import { isTauri } from '../desktop/updater';
import { downloadExample, savedExampleFiles } from '../fs/examples';
import { useNotices } from '../ui/notice-store';
import { cacheStorageLookup, freeStorage, packParts, pruneStaleCaches, sessionPack, warmOfflinePack } from './assets';
import { demoController, demoFraction, planDemo, type DemoPlan, type DemoSnapshot } from './demo-pack';
import { refreshShared } from './useOfflineAvailability';

interface DemoStore extends DemoSnapshot {
  /** Bumped when example files may have changed: the examples list reads its saved files again. */
  examplesVersion: number;
}

export const useDemoPack = create<DemoStore>(() => ({
  items: null,
  desktop: false,
  running: false,
  outcome: null,
  warning: null,
  examplesVersion: 0,
}));

/** Where the demo cannot be saved (no service worker controls the page, no pack): null. */
async function plan(): Promise<DemoPlan | null> {
  const saved = await savedExampleFiles();
  if (isTauri()) return planDemo({ pack: null, parts: null, saved, desktop: true });
  const lookup = cacheStorageLookup();
  const controlled = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
  const pack = lookup && controlled ? await sessionPack() : null;
  if (!lookup || !pack) return null;
  return planDemo({ pack, parts: await packParts(pack, lookup), saved, desktop: false });
}

const controller = demoController(
  {
    plan,
    freeStorage: () => freeStorage(),
    online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    warm: async (parts, o) => {
      const pack = await sessionPack();
      const lookup = cacheStorageLookup();
      if (!pack || !lookup) throw new Error('No offline pack.');
      const status = await warmOfflinePack(pack, { lookup, parts, signal: o.signal, onProgress: o.onProgress });
      // Settings' "Available offline: …" line and the status bar follow each part as it is saved.
      void refreshShared();
      return status;
    },
    download: (id, o) => downloadExample(id, { signal: o.signal, onProgress: o.onProgress }),
    after: async (outcome) => {
      const pack = isTauri() ? null : await sessionPack();
      // Copies an earlier version left behind are no longer needed.
      if (pack && outcome === 'ready') await pruneStaleCaches(pack);
      await refreshShared();
    },
  },
  (s) => {
    const was = useDemoPack.getState();
    const examplesChanged = was.running && !s.running;
    useDemoPack.setState({ ...s, ...(examplesChanged ? { examplesVersion: was.examplesVersion + 1 } : {}) });
    // The status bar's "Offline use: saving 42%" (the same item "Make available offline" uses).
    if (s.running && s.items) useNotices.setState({ offlineSaving: demoFraction(s.items) * 100 });
    else if (s.running) useNotices.setState({ offlineSaving: -1 });
    else if (was.running) useNotices.setState({ offlineSaving: null });
  },
);

export const loadDemoPlan = controller.load;
export const startDemo = controller.start;
export const stopDemo = controller.stop;
