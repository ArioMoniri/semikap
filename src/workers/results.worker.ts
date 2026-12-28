/// <reference lib="webworker" />
/**
 * Results worker: runs the results engine of a locked study (its bootstraps
 * of B 20 000 and more) off the main thread and reports how far each
 * bootstrap is, so the results page stays live on studies of thousands of
 * units (S3 follow-up). One job per worker; the page cancels by terminating
 * it, and a reload ends it with the page. What it receives and sends is in
 * lib/results/results-job.ts: no file names and no profile name.
 */
import { jobErrorMessage, runResultsJob, type ResultsJob, type ResultsMessage } from '../lib/results/results-job';

const post = (m: ResultsMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

/** At most one progress message per this many ms, plus the end of each bootstrap. */
const EVERY_MS = 100;

self.onmessage = (e: MessageEvent<ResultsJob>) => {
  let last = 0;
  runResultsJob(e.data, (p) => {
    const now = Date.now();
    if (p.done !== p.total && now - last < EVERY_MS) return;
    last = now;
    post({ type: 'progress', ...p });
  }).then(
    (computed) => post({ type: 'done', computed }),
    (err: unknown) => post({ type: 'error', message: jobErrorMessage(err) }),
  );
};
