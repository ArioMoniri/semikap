/// <reference lib="webworker" />
/**
 * DICOM reference worker (issue #188): checks that a DICOM-SEG picked in
 * Score cases belongs to the open series, then decodes it and places it on
 * that series' grid, off the main thread, with the steps the page would run
 * (`readDicomReference`, lib/datasets/dicom-seg-runner.ts). The mask moves to
 * the page (transferred, not copied). One file per worker; the page ends it.
 */
import { readDicomReference, type SegReadMessage, type SegReadRequest } from '../lib/datasets/dicom-seg-runner';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: SegReadMessage, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

scope.onmessage = (e: MessageEvent<SegReadRequest>) => {
  const { bytes, target, open } = e.data;
  post({ type: 'started' });
  try {
    const outcome = readDicomReference(bytes, target, open);
    post({ type: 'done', outcome }, outcome.kind === 'seg' ? [outcome.seg.mask.buffer as ArrayBuffer] : []);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
