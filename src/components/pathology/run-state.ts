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
 * belongs to that slide (#178): as soon as another slide starts opening the
 * run is stopped, and a result that still comes back is dropped unless its
 * slide is the one open, with no other slide loading.
 */
let owner: { slide: object; stop(): void } | null = null;
/** The slide open now, and the one being opened (its file is still loading). */
let openSlide: object | null = null;
let openingSlide: object | null = null;

/** A slide of the open slide's own: anything else stops the run. */
function stopRunUnlessOn(slide: object): void {
  if (!owner || owner.slide === slide) return;
  const { stop } = owner;
  owner = null;
  stop();
  setPathologyRun({ active: false, progress: null, error: null });
}

/** A slide starts loading: a run on another slide is stopped now, not when the load ends. */
export function slideOpening(slide: object): void {
  openingSlide = slide;
  stopRunUnlessOn(slide);
}

/** A slide is open. */
export function slideOpened(slide: object): void {
  openSlide = slide;
  if (openingSlide === slide) openingSlide = null;
  stopRunUnlessOn(slide);
}

/** A slide could not be opened: the slide that was open stays. */
export function slideOpenFailed(slide: object): void {
  if (openingSlide === slide) openingSlide = null;
}

/** How a run on a slide ended. */
export type SlideRunEnd<T> =
  | { kind: 'done'; out: T }
  /** Stopped because another slide was opened. */
  | { kind: 'stopped' }
  /** It ended, but its slide is no longer open, or another slide is loading. */
  | { kind: 'stale' };

/**
 * Run `start` as the pathology run on `slide`. `stopWorker` ends its worker
 * when another slide is opened; `isLive` (passed to `start`) is false from
 * then on, for its progress reports. A stopped run gives nothing, not even
 * its error.
 */
export async function runOnSlide<T>(
  slide: object,
  start: (isLive: () => boolean) => Promise<T>,
  stopWorker: () => void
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
  try {
    const out = await Promise.race([start(() => !stopped), stoppedSignal]);
    // Checked again here: a result can arrive in the same moment the run is stopped.
    if (stopped || out === STOPPED) return { kind: 'stopped' };
    if (openingSlide !== null || openSlide !== slide) return { kind: 'stale' };
    return { kind: 'done', out };
  } catch (e) {
    if (stopped) return { kind: 'stopped' };
    throw e;
  } finally {
    if (owner?.stop === stop) owner = null;
  }
}

const STOPPED = Symbol('stopped');
