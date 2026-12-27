/**
 * Run a matching job (geometry/match.ts) in the match worker. Where no
 * worker starts (an old browser, a refused worker, the unit tests in node)
 * the job runs in the page instead, with the same result.
 */
import { watchWorker } from '../diagnostics/crash-log';
import { matchCases, type MatchJob, type MatchMessage, type MatchResult } from './match';

export interface MatchRunOptions {
  signal?: AbortSignal;
  /** The worker to run in; null runs in the page. For tests. */
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return watchWorker(new Worker(new URL('../../workers/match.worker.ts', import.meta.url), { type: 'module' }), 'match');
}

const aborted = () => new DOMException('Matching was cancelled.', 'AbortError');

/** The matched cases and totals of a job. */
export function runMatch(job: MatchJob, opts: MatchRunOptions = {}): Promise<MatchResult> {
  let worker: Worker | null = null;
  try {
    worker = (opts.makeWorker ?? defaultWorker)();
  } catch {
    worker = null;
  }
  const inPage = () => new Promise<MatchResult>((resolve) => resolve(matchCases(job.cases, job.rule, job.context)));
  if (!worker) return inPage();
  const w = worker;
  return new Promise<MatchResult>((resolve, reject) => {
    let heard = false;
    opts.signal?.addEventListener('abort', () => {
      w.terminate();
      reject(aborted());
    });
    w.addEventListener('message', (e: MessageEvent<MatchMessage>) => {
      heard = true;
      w.terminate();
      if (e.data.type === 'done') resolve(e.data.result);
      else reject(new Error(e.data.message));
    });
    // A worker that fails before it answers (it could not load): run in the page.
    w.addEventListener('error', () => {
      w.terminate();
      if (!heard) inPage().then(resolve, reject);
      else reject(new Error('The match worker stopped. It may have run out of memory.'));
    });
    w.postMessage(job);
  });
}
