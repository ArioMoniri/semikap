/**
 * Read a DICOM-SEG reference in a worker (issue #188), so the page stays
 * live while a large SEG is decoded and placed (a 512 × 512 × 300 RLE
 * LABELMAP held the page for 1.65 s). The worker runs the same reader
 * (`readDicomSeg`, dicom-seg-import.ts), so the mask is the same voxel for
 * voxel; where no worker starts (an old browser, a refused worker, the unit
 * tests in node) the reader runs in the page.
 */
import { recordWorkerError } from '../diagnostics/crash-log';
import type { VolumeGeometry } from '../ohif/geometry';
import { readDicomSeg, type DicomSegReference, type OpenSeriesIds } from './dicom-seg-import';

/** What the page sends the SEG worker. */
export interface SegReadRequest {
  bytes: Uint8Array;
  target?: VolumeGeometry;
  open?: OpenSeriesIds;
}

/** Messages of the SEG worker. */
export type SegReadMessage =
  /** The worker has loaded: an error from now on is a crash, not a worker that could not start. */
  | { type: 'started' }
  | { type: 'done'; result: DicomSegReference }
  /** The reader refused the file: its one plain sentence. */
  | { type: 'error'; message: string };

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  // Its errors are recorded below: only those of a worker that had started.
  return new Worker(new URL('../../workers/dicom-seg.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * `readDicomSeg(bytes, target, open)` off the main thread. Rejects with the
 * reader's own sentence when it refuses the file. The page keeps `bytes`.
 */
export function readDicomSegInWorker(
  bytes: Uint8Array,
  target?: VolumeGeometry,
  open?: OpenSeriesIds,
  opts: { makeWorker?: () => Worker | null } = {}
): Promise<DicomSegReference> {
  const inPage = () => new Promise<DicomSegReference>((resolve) => resolve(readDicomSeg(bytes, target, open)));
  let worker: Worker | null = null;
  try {
    worker = (opts.makeWorker ?? defaultWorker)();
  } catch {
    worker = null;
  }
  if (!worker) return inPage();
  const w = worker;
  return new Promise<DicomSegReference>((resolve, reject) => {
    let heard = false;
    let settled = false;
    const finish = () => {
      settled = true;
      w.terminate();
    };
    w.addEventListener('message', (e: MessageEvent<SegReadMessage>) => {
      heard = true;
      if (settled) return;
      const m = e.data;
      if (m.type === 'started') return;
      finish();
      if (m.type === 'done') resolve(m.result);
      else reject(new Error(m.message));
    });
    // A worker that fails before it says anything (it could not load): read
    // in the page, which is not a crash. One that fails once started is.
    w.addEventListener('error', (ev) => {
      if (settled) return;
      finish();
      if (heard) {
        recordWorkerError(ev, 'dicom-seg');
        reject(new Error((ev as ErrorEvent).message || 'Reading the DICOM-SEG stopped.'));
      } else inPage().then(resolve, reject);
    });
    // One copy of the file goes to the worker (moved, not copied again).
    const copy = bytes.slice();
    const request: SegReadRequest = { bytes: copy, ...(target ? { target } : {}), ...(open ? { open } : {}) };
    w.postMessage(request, [copy.buffer]);
  });
}
