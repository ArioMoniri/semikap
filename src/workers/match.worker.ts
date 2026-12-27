/// <reference lib="webworker" />
/**
 * Match worker: matches one study's findings (geometry/match.ts) off the
 * main thread, so tens of thousands of cells or nuclei on a slide never
 * stall the page (#258, slice G2). One job per message.
 */
import { matchCases, type MatchJob, type MatchMessage } from '../lib/geometry/match';

const post = (m: MatchMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = (e: MessageEvent<MatchJob>) => {
  try {
    const t0 = performance.now();
    const result = matchCases(e.data.cases, e.data.rule, e.data.context);
    post({ type: 'done', result, ms: performance.now() - t0 });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
