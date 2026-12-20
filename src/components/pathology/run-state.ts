import { useSyncExternalStore } from 'react';
import type { PathologyInferenceProgress } from '../../workers/pathology-inference.worker';
import { CONNECT_ONCE } from '../../lib/offline/assets';

/**
 * What a failed run says. Offline before the model runtime was downloaded:
 * one plain sentence that names only the runtime, since the pathology viewer
 * comes with the app (CONNECT_ONCE also names Radiology's viewer).
 */
export function pathologyRunError(offline: string | null, e: unknown): string {
  if (offline === CONNECT_ONCE)
    return 'Connect once to download the model runtime, then this works offline.';
  return offline ?? `Inference failed: ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * The one pathology run: whether it is going, how far it is, and why the last
 * one failed. Kept outside the components so a second click, or a panel
 * mounted again while a run is going, cannot start another worker, and so the
 * Run step and the example's "Next step" show the same progress and error.
 */
export interface PathologyRunState {
  active: boolean;
  progress: PathologyInferenceProgress | null;
  error: string | null;
}

let state: PathologyRunState = { active: false, progress: null, error: null };
const listeners = new Set<() => void>();

export function setPathologyRun(patch: Partial<PathologyRunState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const pathologyRun = (): PathologyRunState => state;

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function usePathologyRun(): PathologyRunState {
  return useSyncExternalStore(subscribe, pathologyRun);
}

/**
 * The run under way: the slide it started on and how to stop it. A run
 * belongs to that slide (#178): it is stopped when another slide has opened,
 * and whatever it gives back (a result or an error) is dropped unless its
 * slide is the one open, with no other slide loading. While another slide
 * loads the run goes on, so a slide that then fails to open keeps its run.
 */
let owner: { slide: object; stop(): void } | null = null;
/** The slide open now, and the one being opened (its file is still loading). */
let openSlide: object | null = null;
let openingSlide: object | null = null;

/** A run on any slide but this one is stopped. */
function stopRunUnlessOn(slide: object): void {
  if (!owner || owner.slide === slide) return;
  const { stop } = owner;
  owner = null;
  stop();
  setPathologyRun({ active: false, progress: null, error: null });
}

/** A slide starts loading. A run on the open slide goes on; what it gives back meanwhile is dropped. */
export function slideOpening(slide: object): void {
  openingSlide = slide;
}

/** A slide is open: a run on another slide is stopped. */
export function slideOpened(slide: object): void {
  openSlide = slide;
  if (openingSlide === slide) openingSlide = null;
  stopRunUnlessOn(slide);
}

/** A slide could not be opened: the slide that was open stays, with its run. */
export function slideOpenFailed(slide: object): void {
  if (openingSlide === slide) openingSlide = null;
}

/** How a run on a slide ended. */
export type SlideRunEnd<T> =
  | { kind: 'done'; out: T }
  /** It failed; `message` says why in plain words. */
  | { kind: 'failed'; message: string }
  /** Stopped because another slide was opened. */
  | { kind: 'stopped' }
  /** It ended, but its slide is no longer open, or another slide is loading. */
  | { kind: 'stale' };

/**
 * Run `start` as the pathology run on `slide`. `stopWorker` ends its worker
 * when another slide has opened; `isLive` (passed to `start`) is false from
 * then on, for its progress reports. An error is worded by `explain` (which
 * may take a moment), and the slide is checked again once it is, so neither a
 * result nor an error lands on a slide the run was not on.
 */
export async function runOnSlide<T>(
  slide: object,
  start: (isLive: () => boolean) => Promise<T>,
  stopWorker: () => void,
  explain: (e: unknown) => Promise<string>
): Promise<SlideRunEnd<T>> {
  let stopped = false;
  let wake: () => void = () => undefined;
  const stoppedSignal = new Promise<typeof STOPPED>((resolve) => (wake = () => resolve(STOPPED)));
  const stop = () => {
    stopped = true;
    stopWorker();
    wake();
  };
  owner = { slide, stop };
  // Checked after every wait: the slide may have changed meanwhile.
  const settled = <E extends SlideRunEnd<T>>(end: E): SlideRunEnd<T> => {
    if (stopped) return { kind: 'stopped' };
    if (openingSlide !== null || openSlide !== slide) return { kind: 'stale' };
    return end;
  };
  try {
    let out: T | typeof STOPPED;
    try {
      out = await Promise.race([start(() => !stopped), stoppedSignal]);
    } catch (e) {
      const message = await explain(e);
      return settled({ kind: 'failed', message });
    }
    // A result can arrive in the same moment the run is stopped.
    if (out === STOPPED) return { kind: 'stopped' };
    return settled({ kind: 'done', out });
  } finally {
    if (owner?.stop === stop) owner = null;
  }
}

const STOPPED = Symbol('stopped');
