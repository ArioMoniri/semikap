import { useSyncExternalStore } from 'react';
import type { PathologyInferenceProgress } from '../../workers/pathology-inference.worker';
import { CONNECT_ONCE } from '../../lib/offline/assets';

/**
 * What a failed run says. Offline before the model runtime was downloaded:
 * one plain sentence that names only the runtime, since the pathology viewer
 * comes with the app (CONNECT_ONCE also names Radiology's viewer).
 */
export function pathologyRunError(offline: string | null, e: unknown): string {
  if (offline === CONNECT_ONCE) return 'Connect once to download the model runtime, then this works offline.';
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
 * belongs to that slide (#178): when another slide is opened it is stopped,
 * and a result that still comes back is for a slide no longer open.
 */
let owner: { slide: object; stop(): void } | null = null;

/** Called by the run as it starts; `stop` ends its worker. */
export function claimPathologyRun(slide: object, stop: () => void): void {
  owner = { slide, stop };
}

/** Called by the run as it ends, however it ends. */
export function releasePathologyRun(stop: () => void): void {
  if (owner?.stop === stop) owner = null;
}

/**
 * The open slide changed: a run started on another slide is stopped and
 * nothing of it is kept, not even its error.
 */
export function stopPathologyRunUnlessOn(slide: object | null): void {
  if (!owner || owner.slide === slide) return;
  const { stop } = owner;
  owner = null;
  stop();
  setPathologyRun({ active: false, progress: null, error: null });
}
