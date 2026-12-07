// Where JPEG 2000 tiles are decoded. In a window (the slide viewer) they go
// to a small pool of module workers so OpenJPEG never blocks the page; the
// workers are started on first use and stopped after a minute without work.
// In a worker (pathology inference) or in Node (unit tests) the codec runs
// in the calling thread, which is already off the main thread.

import * as Comlink from 'comlink';
import { watchWorker } from '../../diagnostics/crash-log';
import type { Jp2kWorkerApi } from '../../../workers/jp2k.worker';
import { decodeJp2k, type Jp2kDecodeOptions, type Jp2kImage } from './jp2k';

interface PoolEntry {
  worker: Worker;
  api: Comlink.Remote<Jp2kWorkerApi>;
  busy: number;
}

const IDLE_MS = 60_000;
let pool: PoolEntry[] = [];
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function poolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(4, cores - 1));
}

function canUseWorkers(): boolean {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined';
}

function pickWorker(): PoolEntry {
  if (pool.length < poolSize() && pool.every((p) => p.busy > 0)) {
    const worker = watchWorker(
      new Worker(new URL('../../../workers/jp2k.worker.ts', import.meta.url), { type: 'module' }),
      'jp2k'
    );
    pool.push({ worker, api: Comlink.wrap<Jp2kWorkerApi>(worker), busy: 0 });
  }
  return pool.reduce((a, b) => (b.busy < a.busy ? b : a));
}

function scheduleIdleStop(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pool.some((p) => p.busy > 0)) return scheduleIdleStop();
    for (const p of pool) p.worker.terminate();
    pool = [];
    idleTimer = null;
  }, IDLE_MS);
}

/** Decode a JPEG 2000 codestream, in a worker when the caller is a window. */
export async function decodeJp2kOffThread(
  codestream: Uint8Array,
  opts: Jp2kDecodeOptions = {}
): Promise<Jp2kImage> {
  if (!canUseWorkers()) return decodeJp2k(codestream, opts);
  const entry = pickWorker();
  entry.busy++;
  try {
    // Copy: the tile may be a view into the whole slide file.
    const copy = codestream.slice();
    return await entry.api.decode(Comlink.transfer(copy, [copy.buffer]), opts);
  } finally {
    entry.busy--;
    scheduleIdleStop();
  }
}
