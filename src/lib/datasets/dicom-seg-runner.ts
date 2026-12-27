/**
 * A DICOM reference picked in Score cases, read in a worker (issue #188), so
 * the page stays live while a large DICOM-SEG is parsed, decoded and placed
 * (a 512 × 512 × 300 RLE LABELMAP held the page for 1.65 s). The worker
 * (src/workers/dicom-seg.worker.ts) runs `readDicomReference`, the same steps
 * the page ran: whether the SEG belongs to the open series
 * (`segReferenceProblem`), whether the file is a SEG at all (`isDicomSeg`),
 * then the reader (`readDicomSeg`), so the mask is the same voxel for voxel.
 * Where no worker starts (an old browser, a refused worker, the unit tests
 * in node) the same function runs in the page.
 */
import { recordWorkerError } from '../diagnostics/crash-log';
import type { VolumeGeometry } from '../ohif/geometry';
import { isDicomSeg, readDicomSeg, type DicomSegReference, type OpenSeriesIds } from './dicom-seg-import';
import { segReferenceProblem } from './seg-reference';

/** What a DICOM reference turned out to be. A file the reader refuses throws its one plain sentence. */
export type DicomReferenceOutcome =
  /** A DICOM-SEG, read onto `target`. */
  | { kind: 'seg'; seg: DicomSegReference }
  /** A DICOM-SEG made for another series or frame of reference than the open one. */
  | { kind: 'problem'; message: string }
  /** Not a DICOM-SEG (an RTSTRUCT, say): the page reads it. */
  | { kind: 'not-seg' };

/** The page's steps for a DICOM reference, wherever they run. */
export function readDicomReference(bytes: Uint8Array, target?: VolumeGeometry, open?: OpenSeriesIds): DicomReferenceOutcome {
  const problem = open ? segReferenceProblem(bytes, open) : null;
  if (problem) return { kind: 'problem', message: problem };
  if (!isDicomSeg(bytes)) return { kind: 'not-seg' };
  return { kind: 'seg', seg: readDicomSeg(bytes, target, open) };
}

/** What the page sends the worker. */
export interface SegReadRequest {
  bytes: Uint8Array;
  target?: VolumeGeometry;
  open?: OpenSeriesIds;
}

/** Messages of the worker. */
export type SegReadMessage =
  /** The worker has loaded: an error from now on is a crash, not a worker that could not start. */
  | { type: 'started' }
  | { type: 'done'; outcome: DicomReferenceOutcome }
  /** The reader refused the file: its one plain sentence. */
  | { type: 'error'; message: string };

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  // Its errors are recorded below: only those of a worker that had started.
  return new Worker(new URL('../../workers/dicom-seg.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * `readDicomReference(bytes, target, open)` off the main thread. Rejects
 * with the reader's own sentence when it refuses the file. The page keeps
 * `bytes` (the worker gets a copy).
 */
export function readDicomReferenceInWorker(
  bytes: Uint8Array,
  target?: VolumeGeometry,
  open?: OpenSeriesIds,
  opts: { makeWorker?: () => Worker | null } = {}
): Promise<DicomReferenceOutcome> {
  const inPage = () => new Promise<DicomReferenceOutcome>((resolve) => resolve(readDicomReference(bytes, target, open)));
  let worker: Worker | null = null;
  try {
    worker = (opts.makeWorker ?? defaultWorker)();
  } catch {
    worker = null;
  }
  if (!worker) return inPage();
  const w = worker;
  return new Promise<DicomReferenceOutcome>((resolve, reject) => {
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
      if (m.type === 'done') resolve(m.outcome);
      else reject(new Error(m.message));
    });
    // A worker that fails before it says anything (it could not load): run
    // in the page, which is not a crash. One that fails once started is.
    w.addEventListener('error', (ev) => {
      if (settled) return;
      finish();
      if (heard) {
        recordWorkerError(ev, 'dicom-seg');
        reject(new Error((ev as ErrorEvent).message || 'Reading the DICOM file stopped.'));
      } else inPage().then(resolve, reject);
    });
    // One copy of the file goes to the worker (moved, not copied again).
    const copy = bytes.slice();
    const request: SegReadRequest = { bytes: copy, ...(target ? { target } : {}), ...(open ? { open } : {}) };
    w.postMessage(request, [copy.buffer]);
  });
}
