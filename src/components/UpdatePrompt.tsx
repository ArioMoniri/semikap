import { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { X } from 'lucide-react';
import { Button } from './ui/Button';
import { checkDesktopUpdate, isTauri, type DesktopUpdateInfo } from '../lib/desktop/updater';
import { allOffline, useOfflineAvailability } from '../lib/offline/useOfflineAvailability';

const DESKTOP_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h

/** The service-worker state the banner shows (always idle on desktop). */
interface SwState {
  needRefresh: boolean;
  setNeedRefresh: (v: boolean) => void;
  offlineReady: boolean;
  setOfflineReady: (v: boolean) => void;
  updateServiceWorker: (reload?: boolean) => Promise<void>;
}

const NO_SERVICE_WORKER: SwState = {
  needRefresh: false,
  setNeedRefresh: () => undefined,
  offlineReady: false,
  setOfflineReady: () => undefined,
  updateServiceWorker: () => Promise.resolve(),
};

/**
 * Update notifier. Handles two distinct cases:
 *
 *   1. PWA in a browser tab: vite-plugin-pwa's service-worker registration
 *      reports `needRefresh` when a new build is waiting; "Reload" activates
 *      it.
 *
 *   2. Tauri desktop app: the bundled updater plugin polls a remote
 *      `latest.json` manifest, and when a signed bundle is available, the
 *      "Install update" button downloads and applies it. The desktop app
 *      registers no service worker: its files ship inside the app (served
 *      from http://127.0.0.1 since the localhost origin), and a worker would
 *      keep serving the previous version's files after an update.
 */
export function UpdatePrompt() {
  return isTauri() ? <UpdateBanner sw={NO_SERVICE_WORKER} /> : <PwaUpdatePrompt />;
}

function PwaUpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        setInterval(() => {
          void registration.update();
        }, 60 * 60 * 1000);
      }
    },
    onRegisterError(error) {
      console.warn('[TAMIAS] SW registration error:', error);
    },
  });
  return <UpdateBanner sw={{ needRefresh, setNeedRefresh, offlineReady, setOfflineReady, updateServiceWorker }} />;
}

function UpdateBanner({ sw }: { sw: SwState }) {
  const { needRefresh, setNeedRefresh, offlineReady, setOfflineReady, updateServiceWorker } = sw;
  const [hidden, setHidden] = useState(false);
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);

  // Desktop update poll.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const run = async () => {
      const info = await checkDesktopUpdate();
      if (!cancelled && info.available) setDesktopUpdate(info);
    };
    void run();
    const id = window.setInterval(run, DESKTOP_CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (needRefresh || offlineReady || desktopUpdate?.available) setHidden(false);
  }, [needRefresh, offlineReady, desktopUpdate]);

  // "Ready to work offline" is informational: it goes away on its own.
  useEffect(() => {
    if (!offlineReady || needRefresh || desktopUpdate?.available) return;
    const id = window.setTimeout(() => setOfflineReady(false), 6000);
    return () => window.clearTimeout(id);
  }, [offlineReady, needRefresh, desktopUpdate, setOfflineReady]);

  if (hidden || (!needRefresh && !offlineReady && !desktopUpdate?.available)) return null;

  const handleDesktopApply = async () => {
    if (!desktopUpdate?.apply) return;
    setInstalling(true);
    try {
      await desktopUpdate.apply();
    } catch (e) {
      console.error('[TAMIAS] Desktop update install failed:', e);
      setInstalling(false);
    }
  };

  // Release notes in latest.json are raw markdown. Strip headings, table
  // rows, bullets and HTML so the banner shows a short plain teaser; the
  // full notes are on the release page.
  const teaser = desktopUpdate?.notes
    ? desktopUpdate.notes
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .filter((line) => !/^\s*#{1,6}\s/.test(line))
        .filter((line) => !/^\s*\|/.test(line))
        .filter((line) => !/^\s*[-*+]\s/.test(line))
        .filter((line) => !/^\s*<\/?\w/.test(line))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 280)
    : '';

  const dismiss = () => {
    if (offlineReady) setOfflineReady(false);
    if (needRefresh) setNeedRefresh(false);
    setHidden(true);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      // Bottom-left, over the side panel and clear of the 64px rail (plus 8px):
      // bottom-right is where the viewer shows its slice index and window/level.
      className="pointer-events-auto fixed bottom-8 left-[72px] z-50 w-72 rounded-md border border-line-strong bg-raised p-3 text-body-sm shadow-overlay"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          {desktopUpdate?.available ? (
            <>
              <div className="text-title font-semibold text-fg">TAMIAS {desktopUpdate.version} is available</div>
              {teaser && (
                <p className="line-clamp-3 text-muted" title={desktopUpdate.notes}>
                  {teaser}
                </p>
              )}
              <div className="flex gap-2 pt-1">
                <Button variant="primary" size="sm" onClick={() => void handleDesktopApply()} disabled={installing}>
                  {installing ? 'Installing' : 'Restart to update'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setDesktopUpdate(null);
                    setHidden(true);
                  }}
                  disabled={installing}
                >
                  Later
                </Button>
              </div>
            </>
          ) : needRefresh ? (
            <>
              <div className="text-title font-semibold text-fg">A new version of TAMIAS is ready</div>
              <p className="text-muted">Reload to start using it. Open files stay on this device.</p>
              <div className="flex gap-2 pt-1">
                <Button variant="primary" size="sm" onClick={() => void updateServiceWorker(true)}>
                  Reload
                </Button>
                <Button size="sm" variant="ghost" onClick={dismiss}>
                  Later
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="text-title font-semibold text-fg">Ready to work offline</div>
              <OfflineReadyText />
            </>
          )}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={dismiss}>
          <X />
        </Button>
      </div>
    </div>
  );
}

/**
 * The service worker installs the app shell only. Unless the viewer and model
 * runtime are cached too, say so and point to Settings.
 */
function OfflineReadyText() {
  const [state] = useOfflineAvailability();
  if (state.kind === 'ready' && allOffline(state.status)) {
    return <p className="text-muted">TAMIAS, its viewer and its model runtime work without a network connection.</p>;
  }
  return (
    <p className="text-muted">
      The app works offline. For the viewer and models, use Settings › Storage › Make available offline.
    </p>
  );
}
