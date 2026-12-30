/**
 * The update checks, started by main.tsx before the app is mounted. They live
 * outside React on purpose: a release that throws while rendering must still
 * be replaceable, so the service worker and what it says about a waiting
 * version cannot depend on the app rendering. The status bar's "Update
 * ready" item reads the notice store; the error screen's "Reload app" calls
 * {@link reloadApp}.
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
import { leaveWithoutAsking } from '../state/unsaved-work';
import { checkDesktopUpdate, isTauri } from '../desktop/updater';
import { useNotices } from '../ui/notice-store';
import { installErrorText } from '../ui/update-flow';
import { watchServiceWorker, type SwContainer, type SwWatch } from './sw-update';

const DESKTOP_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
const WEB_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1h

let watch: SwWatch | null = null;

/** Web: register the service worker, and note a new version when one is waiting. Never reloads by itself. */
function watchWebUpdates(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const base = import.meta.env.BASE_URL;
  const start = () => {
    watch = watchServiceWorker({
      container: navigator.serviceWorker as unknown as SwContainer,
      url: `${base}sw.js`,
      scope: base,
      // A newer waiting version brings the banner back after "Later".
      onUpdateReady: () => useNotices.setState({ reloadForUpdate: () => watch?.apply(), webUpdateLater: false }),
      // Another tab applied an update: this page's files are gone from the cache.
      onOutOfDate: () => useNotices.setState({ outOfDate: true }),
      onError: (e) => console.warn('[TAMIAS] SW registration error:', e),
      // After "Reload now", whose dialog said what a reload loses: the browser does not ask again.
      reload: () => {
        leaveWithoutAsking();
        window.location.reload();
      },
    });
    window.setInterval(() => void watch?.check(), WEB_CHECK_INTERVAL_MS);
  };
  // After the page has loaded: installing the worker downloads the app shell.
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

/** Desktop: ask the updater now and every 6 hours. */
function watchDesktopUpdates(): void {
  const run = async () => {
    const info = await checkDesktopUpdate();
    if (info.available) useNotices.setState({ desktopUpdate: info });
  };
  void run();
  window.setInterval(() => void run(), DESKTOP_CHECK_INTERVAL_MS);
}

/**
 * "Install and restart" (the banner, the update page, the status bar's dialog):
 * download the signed update with progress, install it and restart. A failure
 * is kept as a plain sentence for the page; the raw error goes to the console.
 */
export async function installDesktopUpdate(): Promise<void> {
  const { desktopUpdate, updateInstall } = useNotices.getState();
  if (!desktopUpdate?.apply || updateInstall.phase === 'downloading') return;
  useNotices.setState({ updateInstall: { phase: 'downloading', progress: { downloaded: 0, total: null } } });
  try {
    await desktopUpdate.apply((downloaded, total) =>
      useNotices.setState({ updateInstall: { phase: 'downloading', progress: { downloaded, total } } })
    );
  } catch (e) {
    console.error('[TAMIAS] Desktop update install failed:', e);
    useNotices.setState({ updateInstall: { phase: 'failed', message: installErrorText(e) } });
  }
}

/** Start watching for a new version (once, from main.tsx). */
export function startUpdateChecks(): void {
  if (isTauri()) watchDesktopUpdates();
  else watchWebUpdates();
}

/** "Reload app" on the error screen: what its button says (N5). */
export type ReloadState = 'idle' | 'reloading' | 'failed';
/** After the reload was asked for, how long the page may still be here before the button says it did not work. */
const RELOAD_GIVE_UP_MS = 10_000;

/**
 * Reload to get out of a broken state (the error screen's "Reload app"): a
 * waiting version takes over first, and with none waiting the server is asked
 * once, so a fixed build replaces one that crashes (sw-update.ts, `recover`).
 * That can take up to 12 s, so `onState` hears "reloading" at once, and
 * "failed" if the page is still here a while after the reload was asked for.
 */
export function reloadApp(
  onState: (s: ReloadState) => void = () => undefined,
  recover: () => Promise<void> = () => (watch ? watch.recover() : Promise.resolve(window.location.reload())),
  giveUpMs = RELOAD_GIVE_UP_MS
): void {
  onState('reloading');
  recover().then(
    () => void setTimeout(() => onState('failed'), giveUpMs),
    () => onState('failed')
  );
}
