/**
 * Start a results job (lib/results/results-job.ts) in the results worker,
 * with progress and cancel, as lib/stats/stats-runner.ts does for the stats
 * worker. Where no worker starts (an old browser, a refused worker, node) the
 * job runs in the page instead, after the page has had a moment to say so;
 * that run cannot be stopped half way, but a cancelled one never delivers.
 *
 * The run is marked in the page's performance timeline
 * (`tamias:results-start`, `tamias:results-end`), so a test can tell the
 * computation from what comes before and after it.
 */
import { watchWorker } from '../diagnostics/crash-log';
import { jobErrorMessage, runResultsJob, type ComputedVersion, type ResultsJob, type ResultsMessage, type ResultsProgress } from './results-job';

/** The job was cancelled; its result, if any, was dropped. */
export class ResultsCancelled extends Error {
  constructor() {
    super('Cancelled.');
    this.name = 'ResultsCancelled';
  }
}

export interface RunningResults {
  result: Promise<ComputedVersion[]>;
  /** Stop the job; `result` rejects with ResultsCancelled. */
  cancel(): void;
}

export interface RunResultsOptions {
  onProgress?: (p: ResultsProgress) => void;
  /** Called when the job runs in the page, because no worker started. */
  onInPage?: () => void;
  /** The worker to run in; null runs the job in the page. For tests. */
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return watchWorker(new Worker(new URL('../../workers/results.worker.ts', import.meta.url), { type: 'module' }), 'results');
}

const mark = (name: string) => {
  try {
    globalThis.performance?.mark?.(name);
  } catch {
    // A timeline that refuses marks changes nothing.
  }
};

export function runResults(job: ResultsJob, opts: RunResultsOptions = {}): RunningResults {
  let cancelled = false;
  let stop: () => void = () => undefined;
  let fail: (e: unknown) => void = () => undefined;
  const result = new Promise<ComputedVersion[]>((resolve, reject) => {
    fail = reject;
    const finish = (r: ComputedVersion[]) => {
      mark('tamias:results-end');
      if (!cancelled) resolve(r);
    };
    const failed = (message: string) => {
      mark('tamias:results-end');
      if (!cancelled) reject(new Error(message));
    };
    const inPage = () => {
      opts.onInPage?.();
      // Let the page say it is computing in the page before the bootstraps hold it.
      const timer = setTimeout(() => {
        if (cancelled) return;
        mark('tamias:results-start');
        runResultsJob(job, opts.onProgress).then(finish, (e: unknown) => failed(jobErrorMessage(e)));
      }, 50);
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
    w.addEventListener('message', (e: MessageEvent<ResultsMessage>) => {
      heard = true;
      const m = e.data;
      if (cancelled) return;
      if (m.type === 'progress') {
        opts.onProgress?.({ version: m.version, versions: m.versions, interval: m.interval, done: m.done, total: m.total });
      } else {
        w.terminate();
        if (m.type === 'done') finish(m.computed);
        else failed(m.message);
      }
    });
    // A worker that fails before it says anything (it could not load): run in the page.
    w.addEventListener('error', () => {
      w.terminate();
      if (cancelled) return;
      if (!heard) inPage();
      else failed('The results worker stopped. It may have run out of memory.');
    });
    mark('tamias:results-start');
    w.postMessage(job);
  });
  return {
    result,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      stop();
      fail(new ResultsCancelled());
    },
  };
}
