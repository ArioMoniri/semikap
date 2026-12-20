/**
 * The desktop window's close request asks first while there is unsaved work
 * (#152), by the same rule as the browser's `beforeunload`
 * (lib/state/unsaved-work.ts). The browser does not send `beforeunload`
 * when the desktop window closes, so the guard listens to Tauri's
 * close-requested event instead.
 *
 * The question is a dialog of the app (components/CloseAppDialog.tsx), not
 * `window.confirm`: on macOS the WebView answers confirm() with Cancel at
 * once without showing anything, so the window could never close. The close
 * is held, the dialog asks, and Close destroys the window. A second close
 * request within a few seconds while the dialog is open closes at once, and
 * so does any failure while asking: the window is never stuck open.
 */

import { create } from 'zustand';
import { unsavedWork } from '../state/unsaved-work';
import { isTauri } from './updater';

/** A second close request this soon after the first, while the question is open, closes. */
const SECOND_CLOSE_MS = 5_000;

export interface CloseQuestion {
  title: string;
  description: string;
  confirmLabel: string;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What the close question says, from the unsaved parts (lib/state/unsaved-work.ts keys). */
export function closeQuestion(pending: readonly string[], masksKept: boolean): CloseQuestion {
  const masks = pending.filter((k) => k.startsWith('segmentation:')).length;
  const rest = pending.length > masks;
  const said: string[] = [];
  if (masks > 0) {
    said.push(`${masks} ${plural(masks, 'mask is', 'masks are')} not exported.`);
    const it = plural(masks, 'It is', 'They are');
    said.push(masksKept ? `${it} kept on this computer for Restore your work.` : `${it} lost when Tamias closes.`);
    if (rest) said.push('Measurements and slide work not exported are lost.');
  } else {
    said.push('Measurements or slide work are not exported. They are lost when Tamias closes.');
  }
  return { title: 'Close Tamias?', description: said.join(' '), confirmLabel: 'Close Tamias' };
}

/** The close-requested event: `preventDefault` keeps the window open. */
export interface CloseRequest {
  preventDefault(): void;
}

/** The part of Tauri's window used here (`getCurrentWindow()`). */
export interface ClosableWindow {
  onCloseRequested(handler: (e: CloseRequest) => void | Promise<void>): Promise<() => void>;
  /** Close without asking again (`core:window:allow-destroy`). */
  destroy(): Promise<void>;
}

export interface CloseGuardDeps {
  unsaved(): readonly string[];
  /** True to close. */
  ask(question: CloseQuestion): Promise<boolean>;
  /** True while the open study's unsaved masks are kept for Restore your work. */
  keptForRestore?(): boolean;
  now?(): number;
}

/** Ask before the window closes while work is unsaved. Resolves to the stop function. */
export async function guardWindowClose(win: ClosableWindow, deps: CloseGuardDeps): Promise<() => void> {
  const now = deps.now ?? (() => Date.now());
  /** When the open question was asked; null while none is open. */
  let askedAt: number | null = null;
  const destroy = () => win.destroy().catch((e: unknown) => console.warn('[TAMIAS] Could not close the window:', (e as Error).message));
  return win.onCloseRequested((e) => {
    let question: CloseQuestion;
    try {
      const pending = deps.unsaved();
      if (pending.length === 0) return;
      if (askedAt !== null) {
        // Asked a moment ago and closed again: the reader means it.
        if (now() - askedAt < SECOND_CLOSE_MS) return;
        e.preventDefault(); // the question is still on screen
        return;
      }
      question = closeQuestion(pending, deps.keptForRestore?.() ?? false);
    } catch {
      return; // the page is going away: nothing to hold the window for
    }
    e.preventDefault();
    askedAt = now();
    void (async () => {
      let close: boolean;
      try {
        close = await deps.ask(question);
      } catch {
        close = true; // no way to ask: never keep the window from closing
      }
      askedAt = null;
      if (close) await destroy();
    })();
  });
}

/* ------------------------------------------------- the in-app question */

interface CloseAskState {
  question: CloseQuestion | null;
  /** Answer the open question (true: close). */
  answer: ((close: boolean) => void) | null;
}

/** The question on screen (components/CloseAppDialog.tsx shows it). */
export const useCloseAsk = create<CloseAskState>(() => ({ question: null, answer: null }));

/** Show the question in the app; resolves to the answer. A question still open is answered with Cancel. */
export function askInApp(question: CloseQuestion): Promise<boolean> {
  useCloseAsk.getState().answer?.(false);
  return new Promise((resolve) => {
    const answer = (close: boolean) => {
      if (useCloseAsk.getState().answer === answer) useCloseAsk.setState({ question: null, answer: null });
      resolve(close);
    };
    useCloseAsk.setState({ question, answer });
  });
}

/** In the desktop app: guard the main window. Elsewhere nothing. Returns the stop function. */
export function startDesktopCloseGuard(opts: { keptForRestore?(): boolean } = {}): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | null = null;
  let stopped = false;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) =>
      guardWindowClose(getCurrentWindow(), { unsaved: unsavedWork, ask: askInApp, ...(opts.keptForRestore ? { keptForRestore: opts.keptForRestore } : {}) })
    )
    .then((off) => {
      if (stopped) off();
      else stop = off;
    })
    .catch((e: unknown) => console.warn('[TAMIAS] Could not watch the window close:', (e as Error).message));
  return () => {
    stopped = true;
    stop?.();
    useCloseAsk.getState().answer?.(false);
  };
}
