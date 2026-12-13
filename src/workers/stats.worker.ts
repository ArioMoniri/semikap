/// <reference lib="webworker" />
/**
 * Stats worker: runs one resampling job (the Readers vs AI bootstrap, the
 * permutation test) off the main thread and reports its progress, so the page
 * stays live on large tables (issue #161). One job per worker; the page
 * cancels by terminating it.
 */
import { computeStats, type StatsJob, type StatsMessage } from '../lib/stats/stats-job';

const post = (m: StatsMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = (e: MessageEvent<StatsJob>) => {
  try {
    const result = computeStats(e.data, (fraction) => post({ type: 'progress', fraction }));
    post({ type: 'done', result });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
