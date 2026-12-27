/**
 * Load a vector layer (vector-load.ts) in the vector worker. Where no worker
 * starts (an old browser, a refused worker, the unit tests in node) the job
 * runs in the page instead, with the same result.
 */
import { watchWorker } from '../diagnostics/crash-log';
import { loadVectorLayer, type VectorJob, type VectorLayerData, type VectorMessage } from './vector-load';

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return watchWorker(new Worker(new URL('../../workers/vector-layer.worker.ts', import.meta.url), { type: 'module' }), 'vector-layer');
}

/** The layer for a file or for findings. Rejects with the reason it cannot be shown. */
export function runVectorJob(job: VectorJob, makeWorker: () => Worker | null = defaultWorker): Promise<VectorLayerData> {
  let worker: Worker | null = null;
  try {
    worker = makeWorker();
  } catch {
    worker = null;
  }
  if (!worker) return loadVectorLayer(job);
  const w = worker;
  return new Promise<VectorLayerData>((resolve, reject) => {
    let heard = false;
    w.addEventListener('message', (e: MessageEvent<VectorMessage>) => {
      heard = true;
      w.terminate();
      if (e.data.type === 'done') resolve(e.data.layer);
      else reject(new Error(e.data.message));
    });
    // A worker that fails before it answers (it could not load): run in the page.
    w.addEventListener('error', () => {
      w.terminate();
      if (!heard) loadVectorLayer(job).then(resolve, reject);
      else reject(new Error('The overlay reader stopped. It may have run out of memory.'));
    });
    // The file's bytes are copied, so the caller keeps its own.
    w.postMessage(job);
  });
}
