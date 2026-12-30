import { startTransition, useEffect, useState } from 'react';
import { useAppStore, type AppState } from './store';

/**
 * A value of the app store, updated in a transition: a change renders this
 * component in a later, interruptible render, not in the task that made the
 * change. For panels that need not follow the store at once (or are often
 * hidden), so that opening a study renders only what shows it then (#240).
 *
 * `useAppStore(selector)` reads through useSyncExternalStore, whose updates
 * React always renders at once (startTransition and useDeferredValue do not
 * help there: the component still renders in the urgent pass). Here the
 * value is component state set inside startTransition instead.
 *
 * `selector` must be stable (a module-level function), and return a value
 * that is the same (===) while nothing it reads changed.
 */
export function useAppStoreLater<T>(selector: (s: AppState) => T): T {
  const [value, setValue] = useState(() => selector(useAppStore.getState()));
  useEffect(() => followLater(selector, (v) => setValue(() => v)), [selector]);
  return value;
}

/**
 * The subscription behind {@link useAppStoreLater}: `apply` gets the
 * selected value now (a change between the first render and the effect
 * that subscribes is not missed) and after each change of it, each time
 * inside `run` (startTransition). Returns the stop function.
 */
export function followLater<T>(selector: (s: AppState) => T, apply: (v: T) => void, run: (fn: () => void) => void = startTransition): () => void {
  const update = () => {
    const next = selector(useAppStore.getState());
    run(() => apply(next));
  };
  update();
  return useAppStore.subscribe((s, prev) => {
    if (selector(s) !== selector(prev)) update();
  });
}

/** The open study ({@link useAppStoreLater}). */
export const selectVolume = (s: AppState) => s.volume;

/** Whether a study is open ({@link useAppStoreLater}). */
export const selectVolumeLoaded = (s: AppState) => s.volume !== null;
