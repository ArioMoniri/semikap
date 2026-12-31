/**
 * The page's side of the built-in tools' worker: one worker, made when a
 * tool first runs and kept while the app is open.
 */
import * as Comlink from 'comlink';
import type { BaselineWorkerApi } from '../../../workers/pathology-baseline.worker';

let remote: Comlink.Remote<BaselineWorkerApi> | null = null;

export function baselineWorker(): Comlink.Remote<BaselineWorkerApi> {
  if (!remote) {
    remote = Comlink.wrap<BaselineWorkerApi>(new Worker(new URL('../../../workers/pathology-baseline.worker.ts', import.meta.url), { type: 'module' }));
  }
  return remote;
}
