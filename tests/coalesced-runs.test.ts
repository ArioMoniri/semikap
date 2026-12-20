import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coalescedRuns } from '../src/lib/state/coalesced-runs';

/**
 * Keeping masks on the device (#152) runs a moment after changes. A slow run
 * (a large CT's masks) must not build a backlog: changes during a run make
 * one more run, not one per change, and it waits twice the last run's time.
 */
describe('coalesced background runs (#152)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A job that takes `ms` of (fake) time and records when each run started. */
  function slowJob(ms: number) {
    const starts: number[] = [];
    let going = 0;
    let most = 0;
    const run = async () => {
      starts.push(Date.now());
      going++;
      most = Math.max(most, going);
      await new Promise((r) => setTimeout(r, ms));
      going--;
    };
    return { run, starts, most: () => most };
  }

  it('a burst of changes makes one run, after the delay', async () => {
    const job = slowJob(100);
    const runs = coalescedRuns(job.run, { delayMs: 800 });
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) {
      runs.request();
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(job.starts).toEqual([t0 + 19 * 50 + 800]);
  });

  it('changes during a slow run make one more run, not one each, and it waits twice the last run', async () => {
    const job = slowJob(3_000);
    const runs = coalescedRuns(job.run, { delayMs: 800 });
    runs.request();
    await vi.advanceTimersByTimeAsync(800);
    expect(job.starts.length).toBe(1);
    // Fifty changes while it runs.
    for (let i = 0; i < 50; i++) {
      runs.request();
      await vi.advanceTimersByTimeAsync(40);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job.starts.length).toBe(2);
    expect(job.most()).toBe(1);
    // The second starts no sooner than twice the first run's time after it ended.
    const firstEnd = job.starts[0]! + 3_000;
    expect(job.starts[1]! - firstEnd).toBeGreaterThanOrEqual(6_000);
  });

  it('a run that throws does not stop later runs; stop ends them', async () => {
    let n = 0;
    const errors: unknown[] = [];
    const runs = coalescedRuns(
      async () => {
        n++;
        if (n === 1) throw new Error('full');
      },
      { delayMs: 10, onError: (e) => errors.push(e) }
    );
    runs.request();
    await vi.advanceTimersByTimeAsync(20);
    runs.request();
    await vi.advanceTimersByTimeAsync(20);
    expect(n).toBe(2);
    expect(errors.length).toBe(1);
    runs.stop();
    runs.request();
    await vi.advanceTimersByTimeAsync(100);
    expect(n).toBe(2);
  });
});
