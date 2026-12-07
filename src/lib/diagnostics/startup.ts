import { isTauri } from '../desktop/updater';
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
