/**
 * Runs of a slow background job (keeping masks on the device, #152) that
 * never pile up: a request waits `delayMs` after the last one (so a burst of
 * changes makes one run), at most one run is waiting while one is going,
 * and a run starts no sooner than twice the last run's time after it ended,
 * so a slow device is not kept busy writing.
 */

export interface CoalescedRuns {
  /** Ask for a run: after the delay, or once the run going now is done. */
  request(): void;
  /** No more runs (one going finishes). */
  stop(): void;
}

export interface CoalescedRunsOptions {
  delayMs: number;
  now?: () => number;
  /** Called when a run throws. */
  onError?: (e: unknown) => void;
}

export function coalescedRuns(run: () => Promise<void>, opts: CoalescedRunsOptions): CoalescedRuns {
  const now = opts.now ?? (() => Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  let lastEnd = -Infinity;
  let lastTook = 0;

  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, ms));
  };
  function fire(): void {
    timer = undefined;
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    const wait = lastEnd + 2 * lastTook - now();
    if (wait > 0) {
      later(wait);
      return;
    }
    running = true;
    const start = now();
    void run()
      .catch((e: unknown) => opts.onError?.(e))
      .finally(() => {
        running = false;
        lastEnd = now();
        lastTook = lastEnd - start;
        if (again && !stopped) {
          again = false;
          later(Math.max(opts.delayMs, 2 * lastTook));
        }
      });
  }
  return {
    request() {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      later(opts.delayMs);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
