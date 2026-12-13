/**
 * Start a stats job (lib/stats/stats-job.ts) in the stats worker, with
 * progress and cancel. Where no worker starts (an old browser, a refused
 * worker, the unit tests in node) the job runs in the page instead, after the
 * page has had a moment to show that it is working; that run cannot be
 * stopped half way, but a cancelled one never delivers its result.
 */
import { watchWorker } from '../diagnostics/crash-log';
import { computeStats, type StatsJob, type StatsMessage, type StatsResult } from './stats-job';

/** The job was cancelled; its result, if any, was dropped. */
export class StatsCancelled extends Error {
  constructor() {
    super('Cancelled.');
    this.name = 'StatsCancelled';
  }
}

export interface RunningStats<T> {
  result: Promise<T>;
  /** Stop the job; `result` rejects with StatsCancelled. */
  cancel(): void;
}

export interface RunStatsOptions {
  /** Share done, 0 to 1. */
  onProgress?: (fraction: number) => void;
  /** The worker to run in; null runs the job in the page. For tests. */
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return watchWorker(new Worker(new URL('../../workers/stats.worker.ts', import.meta.url), { type: 'module' }), 'stats');
}

export function runStats<J extends StatsJob>(job: J, opts: RunStatsOptions = {}): RunningStats<StatsResult<J>> {
  let cancelled = false;
  let stop: () => void = () => undefined;
  let fail: (e: unknown) => void = () => undefined;
  const result = new Promise<StatsResult<J>>((resolve, reject) => {
    fail = reject;
    const inPage = () => {
      const timer = setTimeout(() => {
        if (cancelled) return;
        try {
          const r = computeStats(job, opts.onProgress);
          if (!cancelled) resolve(r);
        } catch (e) {
          if (!cancelled) reject(e);
        }
      }, 0);
      stop = () => clearTimeout(timer);
    };
    let worker: Worker | null = null;
    try {
      worker = (opts.makeWorker ?? defaultWorker)();
    } catch {
      worker = null;
    }
    if (!worker) return inPage();
    const w = worker;
    let heard = false;
    stop = () => w.terminate();
    w.addEventListener('message', (e: MessageEvent<StatsMessage<StatsResult<J>>>) => {
      heard = true;
      const m = e.data;
      if (cancelled) return;
      if (m.type === 'progress') opts.onProgress?.(m.fraction);
      else {
        w.terminate();
        if (m.type === 'done') resolve(m.result);
        else reject(new Error(m.message));
      }
    });
    // A worker that fails before it says anything (it could not load): run in the page.
    w.addEventListener('error', () => {
      w.terminate();
      if (cancelled) return;
      if (!heard) inPage();
      else reject(new Error('The statistics worker stopped. It may have run out of memory.'));
    });
    w.postMessage(job);
  });
  return {
    result,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      stop();
      fail(new StatsCancelled());
    },
  };
}
