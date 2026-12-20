/**
 * The desktop window's close request asks first while there is unsaved work
 * (#152), by the same rule as the browser's `beforeunload`
 * (lib/state/unsaved-work.ts). The browser does not send `beforeunload`
 * when the desktop window closes, so the guard listens to Tauri's
 * close-requested event instead. Closing goes on as usual when nothing is
 * unsaved, when the reader agrees, or when the check itself fails.
 */

import { unsavedWork } from '../state/unsaved-work';
import { isTauri } from './updater';

export const CLOSE_QUESTION = 'Some masks or measurements are not exported. Close TAMIAS anyway?';

/** The close-requested event: `preventDefault` keeps the window open. */
export interface CloseRequest {
  preventDefault(): void;
}

/** The part of Tauri's window used here (`getCurrentWindow()`). */
export interface ClosableWindow {
  onCloseRequested(handler: (e: CloseRequest) => void | Promise<void>): Promise<() => void>;
}

export interface CloseGuardDeps {
  unsaved(): readonly string[];
  /** True to close. */
  ask(question: string): boolean | Promise<boolean>;
}

/** Ask before the window closes while work is unsaved. Resolves to the stop function. */
export async function guardWindowClose(win: ClosableWindow, deps: CloseGuardDeps): Promise<() => void> {
  return win.onCloseRequested(async (e) => {
    let pending: readonly string[];
    try {
      pending = deps.unsaved();
    } catch {
      return; // the page is going away: nothing to hold the window for
    }
    if (pending.length === 0) return;
    if (!(await deps.ask(CLOSE_QUESTION))) e.preventDefault();
  });
}

/** In the desktop app: guard the main window. Elsewhere nothing. Returns the stop function. */
export function startDesktopCloseGuard(): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | null = null;
  let stopped = false;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) =>
      guardWindowClose(getCurrentWindow(), { unsaved: unsavedWork, ask: (q) => window.confirm(q) })
    )
    .then((off) => {
      if (stopped) off();
      else stop = off;
    })
    .catch((e: unknown) => console.warn('[TAMIAS] Could not watch the window close:', (e as Error).message));
  return () => {
    stopped = true;
    stop?.();
  };
}
