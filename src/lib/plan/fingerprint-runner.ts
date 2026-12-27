/**
 * Hash a study's input files in the fingerprint worker, with progress and
 * cancel. Where no worker starts (an old browser, a refused worker, the unit
 * tests in node) the files are hashed in the page instead; the bytes are
 * streamed there too, so a large file is never held twice.
 */
import { watchWorker } from '../diagnostics/crash-log';
import { fingerprintFile, type FileFingerprint, type FingerprintInput } from './fingerprint';

export type FingerprintMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; files: FileFingerprint[] }
  | { type: 'error'; message: string };

export interface FingerprintOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** The worker to run in; null hashes in the page. For tests. */
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return watchWorker(new Worker(new URL('../../workers/fingerprint.worker.ts', import.meta.url), { type: 'module' }), 'fingerprint');
}

const aborted = () => new DOMException('Fingerprinting was cancelled.', 'AbortError');

async function inPage(inputs: readonly FingerprintInput[], opts: FingerprintOptions): Promise<FileFingerprint[]> {
  const out: FileFingerprint[] = [];
  for (const input of inputs) {
    if (opts.signal?.aborted) throw aborted();
    out.push(await fingerprintFile(input));
    opts.onProgress?.(out.length, inputs.length);
  }
  return out;
}

/** Both hashes of every input file, in input order. */
export function fingerprintFiles(inputs: readonly FingerprintInput[], opts: FingerprintOptions = {}): Promise<FileFingerprint[]> {
  let worker: Worker | null = null;
  try {
    worker = (opts.makeWorker ?? defaultWorker)();
  } catch {
    worker = null;
  }
  if (!worker) return inPage(inputs, opts);
  const w = worker;
  return new Promise<FileFingerprint[]>((resolve, reject) => {
    let heard = false;
    const stop = () => w.terminate();
    opts.signal?.addEventListener('abort', () => {
      stop();
      reject(aborted());
    });
    w.addEventListener('message', (e: MessageEvent<FingerprintMessage>) => {
      heard = true;
      const m = e.data;
      if (m.type === 'progress') opts.onProgress?.(m.done, m.total);
      else {
        stop();
        if (m.type === 'done') resolve(m.files);
        else reject(new Error(m.message));
      }
    });
    // A worker that fails before it says anything (it could not load): hash in the page.
    w.addEventListener('error', () => {
      stop();
      if (!heard) inPage(inputs, opts).then(resolve, reject);
      else reject(new Error('The fingerprint worker stopped. It may have run out of memory.'));
    });
    w.postMessage(inputs);
  });
}
