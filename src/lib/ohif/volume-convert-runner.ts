/**
 * Convert a NIfTI / NRRD file in the conversion worker (issue #164), with
 * progress and cancel. Where no worker starts (an old browser, a refused
 * worker, the unit tests in node) the same conversion runs in the page.
 */
import { recordWorkerError } from '../diagnostics/crash-log';
import { convertVolumeFile, forPage, type ConvertedForPage, type ConvertMessage, type ConvertRequest } from './volume-convert';
import type { ConvertModality } from './nifti-to-dicom';

/** The conversion was cancelled (another study is being opened). */
export class ConvertCancelled extends Error {
  constructor() {
    super('Cancelled: another study is being opened.');
    this.name = 'ConvertCancelled';
  }
}

export interface ConvertRunOptions {
  modality?: ConvertModality;
  /** Slices written so far, of all. */
  onProgress?: (done: number, total: number) => void;
  /** Aborting stops the worker; the promise rejects with ConvertCancelled. */
  signal?: AbortSignal;
  /** The worker to run in; null runs in the page. For tests. */
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  // Its errors are recorded below: only those of a worker that had started.
  return new Worker(new URL('../../workers/volume-convert.worker.ts', import.meta.url), { type: 'module' });
}

export function convertInWorker(name: string, bytes: Uint8Array, opts: ConvertRunOptions = {}): Promise<ConvertedForPage> {
  const { signal } = opts;
  if (signal?.aborted) return Promise.reject(new ConvertCancelled());
  const inPage = () =>
    convertVolumeFile(name, bytes, {
      ...(opts.modality ? { modality: opts.modality } : {}),
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    }).then((r) => {
      if (signal?.aborted) throw new ConvertCancelled();
      return forPage(r);
    });
  let worker: Worker | null = null;
  try {
    worker = (opts.makeWorker ?? defaultWorker)();
  } catch {
    worker = null;
  }
  if (!worker) return inPage();
  const w = worker;
  return new Promise<ConvertedForPage>((resolve, reject) => {
    let heard = false;
    let settled = false;
    const finish = () => {
      settled = true;
      w.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      finish();
      reject(new ConvertCancelled());
    };
    signal?.addEventListener('abort', onAbort);
    w.addEventListener('message', (e: MessageEvent<ConvertMessage>) => {
      heard = true;
      if (settled) return;
      const m = e.data;
      if (m.type === 'started') return;
      if (m.type === 'progress') {
        opts.onProgress?.(m.done, m.total);
        return;
      }
      finish();
      if (m.type === 'done') resolve(m.result);
      else reject(new Error(m.message));
    });
    // A worker that fails before it says anything (it could not load, as in
    // some desktop WebViews): run in the page, which is not a crash. One that
    // fails once started is recorded as one.
    w.addEventListener('error', (ev) => {
      if (settled) return;
      finish();
      if (heard) {
        recordWorkerError(ev, 'volume-convert');
        reject(new Error((ev as ErrorEvent).message || 'The conversion stopped.'));
      } else inPage().then(resolve, reject);
    });
    // One copy of the file goes to the worker (moved, not copied again); the
    // page keeps its own to open the study again later.
    const copy = bytes.slice();
    const request: ConvertRequest = { name, bytes: copy, ...(opts.modality ? { modality: opts.modality } : {}) };
    w.postMessage(request, [copy.buffer]);
  });
}
