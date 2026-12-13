import { useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { StatusItem } from './ui/StatusItem';
import { checkDesktopUpdate, isTauri } from '../lib/desktop/updater';
import { watchServiceWorker, type SwContainer } from '../lib/offline/sw-update';
import { useNotices } from '../lib/ui/notice-store';
import { displayVersion, plainReleaseNotes } from '../lib/ui/notices';

const DESKTOP_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
const WEB_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1h

/** Web: register the service worker, and note a new version when one is waiting. Never reloads by itself. */
function watchWebUpdates(): () => void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => undefined;
  const base = import.meta.env.BASE_URL;
  let timer = 0;
  let watch: ReturnType<typeof watchServiceWorker> | null = null;
  const start = () => {
    watch = watchServiceWorker({
      container: navigator.serviceWorker as unknown as SwContainer,
      url: `${base}sw.js`,
      scope: base,
      onUpdateReady: () => useNotices.setState({ reloadForUpdate: () => watch?.apply() }),
      onError: (e) => console.warn('[TAMIAS] SW registration error:', e),
      reload: () => window.location.reload(),
    });
    timer = window.setInterval(() => void watch?.check(), WEB_CHECK_INTERVAL_MS);
  };
  // After the page has loaded: installing the worker downloads the app shell.
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
  return () => {
    window.removeEventListener('load', start);
    window.clearInterval(timer);
    watch?.stop();
  };
}

/** Desktop: ask the updater now and every 6 hours. */
function watchDesktopUpdates(): () => void {
  let cancelled = false;
  const run = async () => {
    const info = await checkDesktopUpdate();
    if (!cancelled && info.available) useNotices.setState({ desktopUpdate: info });
  };
  void run();
  const id = window.setInterval(() => void run(), DESKTOP_CHECK_INTERVAL_MS);
  return () => {
    cancelled = true;
    window.clearInterval(id);
  };
}

/**
 * Update watcher (nothing on screen: the status bar's {@link UpdateItem}
 * shows what it finds). Two distinct cases:
 *
 *   1. PWA in a browser tab: the service worker of a new build installs and
 *      waits. "Reload now" lets it take over. The page never reloads on its
 *      own: that would close the open study, slide or run (issue #138, B-05).
 *
 *   2. Tauri desktop app: the bundled updater plugin polls a remote
 *      `latest.json` manifest, and when a signed bundle is available,
 *      "Restart to update" downloads and applies it. The desktop app
 *      registers no service worker: its files ship inside the app (served
 *      from http://127.0.0.1 since the localhost origin), and a worker would
 *      keep serving the previous version's files after an update.
 */
export function UpdatePrompt() {
  useEffect(() => (isTauri() ? watchDesktopUpdates() : watchWebUpdates()), []);
  return null;
}

/**
 * "Update ready" in the status bar, when a new version is waiting. It stays
 * until the update is applied; "Not now" only closes the dialog.
 */
export function UpdateItem() {
  const reload = useNotices((s) => s.reloadForUpdate);
  const desktop = useNotices((s) => s.desktopUpdate);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);

  if (desktop?.available) {
    const version = desktop.version ?? '';
    const shown = displayVersion(version);
    const notes = desktop.notes ? plainReleaseNotes(desktop.notes) : '';
    const apply = async () => {
      if (!desktop.apply) return;
      setInstalling(true);
      setFailed(false);
      try {
        await desktop.apply();
      } catch (e) {
        console.error('[TAMIAS] Desktop update install failed:', e);
        setInstalling(false);
        setFailed(true);
      }
    };
    return (
      <StatusItem
        id="update"
        label="Update ready"
        status="running"
        help="A new version of TAMIAS can be installed"
        flashOnAppear
        say="Update ready."
        title={shown ? `TAMIAS ${shown} is ready to install` : 'A new version is ready to install'}
        titleTooltip={shown !== version ? `TAMIAS ${version}` : undefined}
      >
        {(close) => (
          <>
            <p className="text-muted">Restarting closes the open study. Unsaved results are lost.</p>
            {notes && (
              <details className="mt-2">
                <summary className="cursor-pointer select-none text-fg hover:underline">What changed</summary>
                <p className="mt-1 max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words text-muted">{notes}</p>
              </details>
            )}
            {failed && (
              <p role="alert" className="mt-2 text-danger">
                The update could not be installed. Try again later.
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="xs" onClick={() => void apply()} disabled={installing}>
                {installing ? 'Installing' : 'Restart to update'}
              </Button>
              <Button size="xs" variant="ghost" onClick={close} disabled={installing}>
                Not now
              </Button>
            </div>
          </>
        )}
      </StatusItem>
    );
  }

  if (!reload) return null;
  return (
    <StatusItem
      id="update"
      label="Update ready"
      status="running"
      help="A new version of TAMIAS is ready"
      flashOnAppear
      say="Update ready."
      title="Update ready"
    >
      {(close) => (
        <>
          <p className="text-muted">A new version is ready. Reloading closes the open study or slide, so reload when you are done.</p>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" size="xs" onClick={reload}>
              Reload now
            </Button>
            <Button size="xs" variant="ghost" onClick={close}>
              Not now
            </Button>
          </div>
        </>
      )}
    </StatusItem>
  );
}
