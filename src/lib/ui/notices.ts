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
  /** What a narrow bar shows ("Saving 42%"); the label stays the item's name (N4). */
  short: string;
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
export function offlineUseItem(state: OfflineAvailability, saving: number | null = null): OfflineUseItem | null {
  if (state.kind === 'checking' || state.kind === 'desktop') return null;
  if (state.kind === 'unsupported') {
    return {
      label: 'Offline use: unavailable',
      short: 'Unavailable',
      // Several things do this; do not name one as the reason.
      help: 'This window cannot keep files for offline use (a private window, or storage is blocked).',
      ready: false,
    };
  }
  // "Make available offline" is running (Settings › Storage): the same percentage it shows.
  if (saving !== null) {
    return {
      label: saving >= 0 ? `Offline use: saving ${Math.round(saving)}%` : 'Offline use: saving…',
      short: saving >= 0 ? `Saving ${Math.round(saving)}%` : 'Saving…',
      help: 'The viewer and model runtimes are being saved for offline use. See Settings › Storage.',
      ready: false,
    };
  }
  if (allOffline(state.status)) {
    return {
      label: 'Offline use: ready',
      short: 'Ready',
      help: 'The app, the viewer and the model runtimes are saved in this browser and work without a connection.',
      ready: true,
    };
  }
  const some = state.status.viewer || state.status.runtime;
  return {
    label: some ? 'Offline use: incomplete' : 'Offline use: app only',
    short: some ? 'Incomplete' : 'App only',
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

/**
 * Identical messages become one problem with a count (an entry's own `count`
 * is how often the store saw it). Newest first. Errors from loading a part of
 * the app are shown as the one plain sentence {@link OUT_OF_DATE}.
 */
export function mergeProblems(errors: readonly { message: string; stack?: string; count?: number }[]): Problem[] {
  const byMessage = new Map<string, Problem>();
  for (const e of errors) {
    const message = plainError(e.message);
    const seen = byMessage.get(message);
    const next: Problem = { message, count: (seen?.count ?? 0) + (e.count ?? 1) };
    const stack = e.stack ?? seen?.stack;
    if (stack !== undefined) next.stack = stack;
    // Re-inserting moves the message to the end: the order is by last occurrence.
    byMessage.delete(message);
    byMessage.set(message, next);
  }
  return [...byMessage.values()].reverse();
}

/**
 * What a tab still running an old version is told (M2 of the review of
 * #138): another tab let the new version take over, and the files this one
 * would load next are gone.
 */
export const OUT_OF_DATE = 'This tab is out of date. Reload it to keep working.';

/** Chromium, WebKit and Firefox words for a part of the app (a chunk or a worker module) that could not be loaded. */
const CHUNK_FAILED =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading chunk \S+ failed/i;

/** Was this error raised because a part of the app could not be loaded (the tab is on an old version)? */
export function isOutOfDateError(message: string): boolean {
  return CHUNK_FAILED.test(message);
}

/** The error as it is shown: the plain sentence for a part of the app that could not be loaded, else the message. */
export function plainError(message: string): string {
  return isOutOfDateError(message) ? OUT_OF_DATE : message;
}

/** Bidirectional controls: in a file name they reverse the text around them ("…gpj.exe" shows as "…exe.jpg"). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

/** Text that came from a file (a name, a message), with bidirectional controls replaced by a visible mark. */
export function safeText(text: string): string {
  return text.replace(BIDI_CONTROLS, '\uFFFD');
}

/**
 * Says errors through the page's one alert at most once every `windowMs`:
 * the first at once, then the different ones that came meanwhile as
 * "4 more problems" (50 errors in a second were 50 announcements). A message
 * already said or counted in this burst is not one more problem, so the count
 * agrees with "N problems" in the bar (N2). `say` writes the alert's text.
 */
export function errorAnnouncer(say: (text: string) => void, windowMs = 2_000): (message: string) => void {
  let quietUntil = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Messages said or counted since the burst began; forgotten once it has been quiet for a window. */
  const known = new Set<string>();
  const fresh = new Set<string>();
  const flush = () => {
    timer = null;
    if (fresh.size === 0) {
      known.clear();
      return;
    }
    say(fresh.size === 1 ? '1 more problem' : `${fresh.size} more problems`);
    for (const m of fresh) known.add(m);
    fresh.clear();
    quietUntil = Date.now() + windowMs;
    timer = setTimeout(flush, windowMs);
  };
  return (message) => {
    if (timer === null && Date.now() >= quietUntil) {
      known.clear();
      known.add(message);
      say(message);
      quietUntil = Date.now() + windowMs;
      timer = setTimeout(flush, windowMs);
      return;
    }
    if (!known.has(message)) fresh.add(message);
  };
}

/** What is open or under way when a reload or restart is asked for (M3, N1). */
export interface AtRisk {
  studyOpen: boolean;
  /** The open study's segmentations (labels drawn and model results). */
  segmentations: number;
  /** The open study's measurements in the viewer. */
  measurements?: number;
  /** A model run, a comparison or another job shown in the status bar. */
  taskRunning?: boolean;
  /** The open slide has brush strokes, a measurement or a SAM mask. */
  slideWork?: boolean;
  verb?: 'Reloading' | 'Restarting';
}

const plural = (n: number, one: string) => (n === 1 ? `Its ${one}` : `Its ${n} ${one}s`);

/**
 * The update dialog's sentence on what "Reload now" (or "Restart") loses:
 * only what is really at risk, and nothing when nothing is open (N1).
 * Results of a comparison are saved as they are made; a model result is a
 * segmentation of the study.
 */
export function reloadLoss({ studyOpen, segmentations, measurements = 0, taskRunning = false, slideWork = false, verb = 'Reloading' }: AtRisk): string {
  const out: string[] = [];
  if (studyOpen) {
    const seg = segmentations > 0;
    if (!seg && measurements === 0) out.push(`${verb} closes the open study; open it again afterwards.`);
    else {
      out.push(`${verb} closes the open study.`);
      if (seg) out.push(`${plural(segmentations, 'segmentation')} will be lost unless you exported ${segmentations === 1 ? 'it' : 'them'}.`);
      if (measurements > 0) out.push(`${plural(measurements, 'measurement')} will be lost${seg ? ' too' : ''}.`);
    }
  }
  if (slideWork) out.push(`${verb} closes the open slide. What you drew or measured on it will be lost.`);
  if (taskRunning) out.push(`${verb} stops the task under way.`);
  return out.join(' ');
}

/** The web update dialog's first sentence: it asks to finish the study or slide only when one is open (N1). */
export function updateReadyText({ studyOpen, slideWork }: { studyOpen: boolean; slideWork: boolean }): string {
  if (studyOpen) return 'A new version is ready. Reload when you are done with this study.';
  if (slideWork) return 'A new version is ready. Reload when you are done with this slide.';
  return 'A new version is ready.';
}

/** Settings › About, web app: how a new version is applied (M4). A reload alone does not do it. */
export const WEB_UPDATE_ADVICE =
  'A new version waits until you choose "Update ready" in the status bar, or until every TAMIAS tab is closed.';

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
export function backendItem(backend: BackendInfo, threads: number, nativeGpu?: string | null): BackendItem {
  const threadWords = `${threads} CPU ${threads === 1 ? 'thread' : 'threads'}`;
  // The desktop app's own runtime runs most models on the graphics card (issue #40).
  if (nativeGpu) {
    return {
      label: "Runs on this computer's graphics card",
      help: `ONNX Runtime in the app with ${nativeGpu}; the web view has ${backend.provider === 'webgpu' ? 'WebGPU' : 'no WebGPU'}.`,
      status: 'success',
    };
  }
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
