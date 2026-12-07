/**
 * Runs heavy foundation-model evaluation (kNN, cross-validated probes, retrieval, CKA)
 * in a dedicated worker, one worker per run. Cancelling terminates the worker, which is
 * the only way to stop a synchronous probe fit part-way.
 */

import * as Comlink from 'comlink';
import type { FoundationEvalWorkerApi } from '../../workers/foundation-eval.worker';
import { watchWorker } from '../diagnostics/crash-log';

export interface EvalWorkerHandle<Api> {
  api: Api;
  terminate(): void;
}

function abortError(): DOMException {
  return new DOMException('Cancelled.', 'AbortError');
}

function defaultCreate(): EvalWorkerHandle<Comlink.Remote<FoundationEvalWorkerApi>> {
  const worker = watchWorker(new Worker(new URL('../../workers/foundation-eval.worker.ts', import.meta.url), { type: 'module' }), 'foundation-eval');
  return { api: Comlink.wrap<FoundationEvalWorkerApi>(worker), terminate: () => worker.terminate() };
}

export async function runInEvalWorker<T, Api = Comlink.Remote<FoundationEvalWorkerApi>>(
  call: (api: Api) => Promise<T>,
  signal?: AbortSignal,
  create: () => EvalWorkerHandle<Api> = defaultCreate as unknown as () => EvalWorkerHandle<Api>,
): Promise<T> {
  if (signal?.aborted) throw abortError();
  const handle = create();
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([call(handle.api), aborted]);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    handle.terminate();
  }
}
