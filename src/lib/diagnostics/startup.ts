import { desktopInfo, isTauri, type DesktopInfo } from '../desktop/updater';
import { importNativeCrashes, installCrashLogger } from './crash-log';

/**
 * Starts the crash log and tells the user, once, when the last session ended
 * badly: the tab or window closed without shutting down, or the desktop app
 * panicked. The details are in Settings, Crash reports.
 */
export function startCrashReporting(notify: (message: string) => void): void {
  const native = isTauri()
    ? importNativeCrashes(async () => {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke<string[]>('take_native_crashes');
      })
    : Promise.resolve(0);
  void Promise.all([installCrashLogger(), native]).then(([exits, panics]) => {
    if (exits + panics > 0) {
      notify('TAMIAS closed unexpectedly last time. The crash report is in Settings, under Crash reports.');
    }
  });
}

/**
 * Desktop only: the notice for a launch that could not use the app's fixed
 * local address (http://127.0.0.1:<port>), or null. The page then runs from
 * tauri://localhost: a different origin, so its storage is separate, and
 * WebKit gives it no cross-origin isolation and no WebGPU.
 */
export function desktopOriginNotice(info: DesktopInfo | null): string | null {
  if (!info?.portBusy) return null;
  return (
    `TAMIAS could not use its local address (port ${info.port} is in use by another program), so it runs in a ` +
    'limited mode this time: one CPU thread, no WebGPU, and your saved profiles and settings are not shown. ' +
    'Quit the program using the port (or another TAMIAS window) and restart TAMIAS.'
  );
}

export function startDesktopNotices(notify: (message: string) => void): void {
  const notice = desktopOriginNotice(desktopInfo());
  if (notice) notify(notice);
}
