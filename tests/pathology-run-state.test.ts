import { describe, expect, it, vi } from 'vitest';
import {
  claimPathologyRun,
  pathologyRun,
  releasePathologyRun,
  setPathologyRun,
  stopPathologyRunUnlessOn,
} from '../src/components/pathology/run-state';

describe('a pathology run belongs to the slide it started on (#178)', () => {
  it('opening another slide stops the run and clears its progress and error', () => {
    const first = { name: 'a' };
    const second = { name: 'b' };
    const stop = vi.fn();
    setPathologyRun({
      active: true,
      progress: { stage: 'inference', done: 3, total: 10 } as never,
      error: null,
    });
    claimPathologyRun(first, stop);

    stopPathologyRunUnlessOn(first);
    expect(stop).not.toHaveBeenCalled();
    expect(pathologyRun().active).toBe(true);

    stopPathologyRunUnlessOn(second);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(pathologyRun()).toEqual({ active: false, progress: null, error: null });

    // Stopped once: a later slide change does not stop it again.
    stopPathologyRunUnlessOn({ name: 'c' });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('a run that ended is not stopped by a later slide change', () => {
    const slide = { name: 'a' };
    const stop = vi.fn();
    claimPathologyRun(slide, stop);
    releasePathologyRun(stop);
    stopPathologyRunUnlessOn({ name: 'b' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('an older run ending does not release a newer one', () => {
    const older = vi.fn();
    const newer = vi.fn();
    claimPathologyRun({ name: 'a' }, older);
    claimPathologyRun({ name: 'a2' }, newer);
    releasePathologyRun(older);
    stopPathologyRunUnlessOn({ name: 'b' });
    expect(newer).toHaveBeenCalledTimes(1);
  });
});
