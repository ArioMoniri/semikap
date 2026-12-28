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

/**
 * The layer for a file or for findings. Rejects with the reason it cannot be
 * shown. A file job's `bytes` are transferred to the worker: do not use them after.
 */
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
      // The file's bytes went to the worker; read in the page only what is still here.
      if (heard) return void reject(new Error('The overlay reader stopped. It may have run out of memory.'));
      if (job.kind === 'file' && job.bytes.byteLength === 0) return void reject(new Error('The overlay reader could not start. Open the file again.'));
      loadVectorLayer(job).then(resolve, reject);
    });
    // A file's bytes are handed over, not copied: the caller reads the file again for another job.
    w.postMessage(job, job.kind === 'file' ? [job.bytes.buffer as ArrayBuffer] : []);
  });
}
