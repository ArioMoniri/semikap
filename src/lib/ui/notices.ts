/**
 * Words and small rules for the notices in the status bar: what the app can
 * do offline, problems (errors), a waiting update and the compute backend.
 * Nothing here touches the page, so it is tested in node.
 */
import { offlineStatusLine } from '../offline/assets';
import type { OfflineAvailability } from '../offline/useOfflineAvailability';
import { allOffline } from '../offline/useOfflineAvailability';
import type { BackendInfo } from '../../types';
import type { Status } from '../../components/ui/Tag';

/* --------------------------------- Offline --------------------------------- */

export interface OfflineUseItem {
  /** Shown in the status bar, at most 24 characters. */
  label: string;
  /** One sentence for the tooltip, at most 120 characters. */
  help: string;
  /** True only when the viewer and both model runtimes are saved. */
  ready: boolean;
}

/**
 * What can be used without a connection, from the same check Settings ›
 * Storage makes. "ready" is said only when every part is saved: the service
 * worker installing the app shell is not enough to open a study offline.
 */
export function offlineUseItem(state: OfflineAvailability): OfflineUseItem | null {
  if (state.kind === 'checking' || state.kind === 'desktop') return null;
  if (state.kind === 'unsupported') {
    return {
      label: 'Offline use: unavailable',
      help: 'This window cannot keep files for offline use. Settings › Storage says why.',
      ready: false,
    };
  }
  if (allOffline(state.status)) {
    return {
      label: 'Offline use: ready',
      help: 'The app, the viewer and the model runtimes are saved in this browser and work without a connection.',
      ready: true,
    };
  }
  const some = state.status.viewer || state.status.runtime;
  return {
    label: some ? 'Offline use: incomplete' : 'Offline use: app only',
    help: `${offlineStatusLine(state.parts)}. See Settings › Storage.`,
    ready: false,
  };
}

/* --------------------------------- Problems -------------------------------- */

/** One error as the Problems list shows it: identical messages are one entry. */
export interface Problem {
  message: string;
  /** How many times it happened. */
  count: number;
  /** The most recent stack trace, when one was captured. */
  stack?: string;
}

/** Identical messages become one problem with a count. Newest first. */
export function mergeProblems(errors: readonly { message: string; stack?: string }[]): Problem[] {
  const byMessage = new Map<string, Problem>();
  for (const e of errors) {
    const seen = byMessage.get(e.message);
    const next: Problem = { message: e.message, count: (seen?.count ?? 0) + 1 };
    const stack = e.stack ?? seen?.stack;
    if (stack !== undefined) next.stack = stack;
    // Re-inserting moves the message to the end: the order is by last occurrence.
    byMessage.delete(e.message);
    byMessage.set(e.message, next);
  }
  return [...byMessage.values()].reverse();
}

export function problemsLabel(n: number): string {
  return n === 1 ? '1 problem' : `${n} problems`;
}

/** "4 times"; nothing for a problem that happened once. */
export function timesLabel(n: number): string {
  return n > 1 ? `${n} times` : '';
}

/**
 * Shorten every unbroken run of more than 49 characters (a path, a long file
 * name) to its first and last `keep` characters. The full text stays in the
 * Problems list and the tooltip.
 */
export function shortenMiddle(text: string, keep = 24): string {
  return text.replace(/\S+/g, (token) =>
    token.length > keep * 2 + 1 ? `${token.slice(0, keep)}…${token.slice(-keep)}` : token
  );
}

/** What "Copy" puts on the clipboard: the whole message, its count and its stack. */
export function problemText(p: Problem): string {
  const times = timesLabel(p.count);
  return `${p.message}${times ? ` (${times})` : ''}${p.stack ? `\n\n${p.stack}` : ''}`;
}

/* ---------------------------------- Update --------------------------------- */

/** "0.16.0-rc.1+build.20261213" is shown as "0.16.0-rc.1"; the full string stays in the tooltip. */
export function displayVersion(version: string): string {
  return version.split('+')[0]!.trim();
}

/**
 * Release notes arrive as markdown. Headings lose their marks, bullets become
 * "•", table rows and HTML lines are dropped; nothing is cut short.
 */
export function plainReleaseNotes(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*<\/?\w/.test(line))
    .map((line) => line.replace(/^\s*#{1,6}\s+/, '').replace(/^\s*[-*+]\s+/, '• ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ---------------------------------- Backend -------------------------------- */

export interface BackendItem {
  label: string;
  help: string;
  status: Status;
}

/**
 * One plain status-bar item for where models run. The names a developer
 * would look for (WebGPU, WASM, the thread count) are in the tooltip.
 */
export function backendItem(backend: BackendInfo, threads: number): BackendItem {
  const threadWords = `${threads} CPU ${threads === 1 ? 'thread' : 'threads'}`;
  if (backend.provider === 'webgpu') {
    const adapter = backend.adapter?.description || (backend.adapter?.vendor !== 'unknown' ? backend.adapter?.vendor : '') || '';
    return {
      label: "Runs on this computer's graphics card",
      help: `WebGPU${adapter ? `, ${adapter}` : ''}. ${threadWords} for steps that run on the CPU.`,
      status: 'success',
    };
  }
  if (!backend.crossOriginIsolated) {
    return {
      label: "Runs on this computer's CPU, one thread",
      help: 'WebAssembly (WASM), 1 CPU thread: this page is not cross-origin isolated, so models run slower.',
      status: 'warning',
    };
  }
  return { label: "Runs on this computer's CPU", help: `WebAssembly (WASM), ${threadWords}.`, status: 'neutral' };
}
