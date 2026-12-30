import { describe, expect, it } from 'vitest';
import { useAppStore } from '../src/lib/state/store';
import { followLater, selectVolume, selectVolumeLoaded } from '../src/lib/state/use-app-store-later';

/**
 * useAppStoreLater (#240): a store value for panels that follow the study a
 * render later. Its subscription: the value now, then each change, each in
 * a transition; the newest change wins.
 */
const volume = (name: string) => ({ name, displaySetInstanceUID: `DS-${name}` }) as never;

describe('following the store in a transition', () => {
  it('gives the value now, then each change, inside the transition', () => {
    useAppStore.getState().setVolume(null);
    const seen: (string | null)[] = [];
    let inTransition = 0;
    const run = (fn: () => void) => {
      inTransition++;
      fn();
    };
    const stop = followLater(selectVolume, (v) => seen.push((v as { name: string } | null)?.name ?? null), run);
    useAppStore.getState().setVolume(volume('a.nii'));
    useAppStore.getState().setVolume(null);
    stop();
    expect(seen).toEqual([null, 'a.nii', null]);
    expect(inTransition).toBe(3);
  });

  it('ends on the newest of two quick changes', () => {
    useAppStore.getState().setVolume(null);
    const queued: (() => void)[] = [];
    let shown: string | null = null;
    // A transition applies later: both updates queue, then run in order.
    const stop = followLater(selectVolume, (v) => (shown = (v as { name: string } | null)?.name ?? null), (fn) => queued.push(fn));
    useAppStore.getState().setVolume(volume('first.nii'));
    useAppStore.getState().setVolume(volume('second.nii'));
    stop();
    for (const fn of queued) fn();
    expect(shown).toBe('second.nii');
  });

  it('catches a change made between the first render and the subscription', () => {
    useAppStore.getState().setVolume(null);
    // The component's first render read "no study"; a study opens before its effect subscribes.
    const firstRender = selectVolumeLoaded(useAppStore.getState());
    useAppStore.getState().setVolume(volume('raced.nii'));
    let value = firstRender;
    const stop = followLater(selectVolumeLoaded, (v) => (value = v), (fn) => fn());
    stop();
    expect(firstRender).toBe(false);
    expect(value).toBe(true);
  });

  it('does nothing for changes that leave the selected value the same', () => {
    useAppStore.getState().setVolume(volume('same.nii'));
    let calls = 0;
    const stop = followLater(selectVolumeLoaded, () => calls++, (fn) => fn());
    useAppStore.getState().setVolume(volume('other.nii'));
    stop();
    expect(calls).toBe(1);
  });
});
