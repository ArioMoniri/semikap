/// <reference lib="webworker" />
/**
 * DICOM-SEG reference worker (issue #188): decodes one DICOM-SEG and places
 * it on the open series' grid, off the main thread, with the same reader the
 * page would run (lib/datasets/dicom-seg-import.ts). The mask moves to the
 * page (transferred, not copied). One file per worker; the page ends it.
 */
import { readDicomSeg } from '../lib/datasets/dicom-seg-import';
import type { SegReadMessage, SegReadRequest } from '../lib/datasets/dicom-seg-runner';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: SegReadMessage, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

scope.onmessage = (e: MessageEvent<SegReadRequest>) => {
  const { bytes, target, open } = e.data;
  post({ type: 'started' });
  try {
    const result = readDicomSeg(bytes, target, open);
    post({ type: 'done', result }, [result.mask.buffer as ArrayBuffer]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
