/**
 * What the status bar's notices show right now: finished-work messages
 * (toasts), the newest error while it is still spelled out, a waiting update,
 * blocked storage, and which popover is open. One store, because the parts
 * that set these (the update check in main.tsx, the storage strip under the
 * top bar, any `toast()` caller) are far from the status bar that shows them.
 */
import { create } from 'zustand';
import type { DesktopUpdateInfo } from '../desktop/updater';
import type { AppError } from '../state/store';
import { readLater, type DownloadProgress } from './update-flow';

export interface ToastAction {
  label: string;
  run(): void;
}

export interface ToastOptions {
  /** One button, such as Undo; the toast closes when it is used. */
  action?: ToastAction;
  /** How long the toast stays, in ms (5 s by default). */
  durationMs?: number;
}

export interface ToastItem extends ToastOptions {
  id: number;
  message: string;
  tone: 'neutral' | 'success';
}

/** The desktop update's download and install, shared by the banner, the status bar and the update page. */
export type UpdateInstall =
  | { phase: 'idle' }
  | { phase: 'downloading'; progress: DownloadProgress }
  | { phase: 'failed'; message: string };

/** The popovers that open from a status-bar item. One at a time. */
export type PopoverId = 'problems' | 'update' | 'storage' | 'message';

interface NoticeState {
  toasts: ToastItem[];
  /** The newest error, for as long as the status bar spells it out; afterwards it is one of the "N problems". */
  fresh: AppError | null;
  /** The pointer or the focus is on the message: its timer waits. */
  held: boolean;
  popover: PopoverId | null;
  /** A new web version is installed and waiting for "Reload now" (null: none). */
  reloadForUpdate: (() => void) | null;
  /**
   * Another tab let a new version take over, or a part of the app could not
   * be loaded: this tab runs an old version whose files are gone. It must be
   * reloaded (the status bar says "Out of date").
   */
  outOfDate: boolean;
  /** "Make available offline" is running: its percentage (-1 before the total is known); null when not. */
  offlineSaving: number | null;
  /** What the error alert says now: at most once every 2 s (see errorAnnouncer). */
  spoken: string;
  /** Whether the open slide has work on it that a reload would lose (set by the pathology view, N1). */
  slideWork: (() => boolean) | null;
  /** The desktop updater found a version. */
  desktopUpdate: DesktopUpdateInfo | null;
  /** The version "Later" was chosen for on the update banner (kept in localStorage). */
  updateLater: string | null;
  /** The web app's banner was put off with "Later"; a newer waiting version clears it. */
  webUpdateLater: boolean;
  updateInstall: UpdateInstall;
  /** The storage check's answer: can this window keep files? Null until known. */
  canSave: boolean | null;
  /** The strip under the top bar was dismissed, or was never shown (the answer came after the first paint). */
  storageStripClosed: boolean;
  /** Said once by the polite live region. */
  announcement: string;
  /**
   * A rail item's keyboard shortcut while the pointer or focus is on it. The
   * status bar shows it under the rail, where it covers nothing being read
   * (a tooltip beside the rail lay on the side panel's first rows).
   */
  hint: string;

  pushToast(message: string, tone: ToastItem['tone'], opts: ToastOptions): void;
  dismissToast(id: number): void;
  setFresh(e: AppError | null): void;
  setHeld(held: boolean): void;
  openPopover(id: PopoverId): void;
  closePopover(): void;
  announce(text: string): void;
  setHint(hint: string): void;
}

let nextId = 1;

export const useNotices = create<NoticeState>((set) => ({
  toasts: [],
  fresh: null,
  held: false,
  popover: null,
  reloadForUpdate: null,
  outOfDate: false,
  offlineSaving: null,
  spoken: '',
  slideWork: null,
  desktopUpdate: null,
  updateLater: readLater(),
  webUpdateLater: false,
  updateInstall: { phase: 'idle' },
  canSave: null,
  storageStripClosed: false,
  announcement: '',
  hint: '',

  pushToast: (message, tone, opts) => set((s) => ({ toasts: [...s.toasts.slice(-3), { id: nextId++, message, tone, ...opts }] })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setFresh: (fresh) => set({ fresh }),
  setHeld: (held) => set({ held }),
  openPopover: (popover) => set({ popover }),
  closePopover: () => set({ popover: null }),
  announce: (announcement) => set({ announcement }),
  setHint: (hint) => set({ hint }),
}));

/** Esc: fold the newest error into the Problems list, or else close the newest message. True if something closed. */
export function closeNewestNotice(): boolean {
  const s = useNotices.getState();
  if (s.fresh) {
    s.setFresh(null);
    return true;
  }
  const last = s.toasts[s.toasts.length - 1];
  if (!last) return false;
  s.dismissToast(last.id);
  return true;
}
