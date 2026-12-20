/// <reference lib="webworker" />
/**
 * Conversion worker (issue #164): reads one NIfTI / NRRD file and writes the
 * DICOM series the viewer shows, off the main thread, so the page stays live
 * while a large volume opens. The parsed volume moves to the page
 * (transferred, not copied); the DICOM files go as Blobs, made here. One file per worker; the page cancels
 * by terminating it.
 */
import { convertVolumeFile, forPage, type ConvertMessage, type ConvertRequest } from '../lib/ohif/volume-convert';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: ConvertMessage, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

scope.onmessage = async (e: MessageEvent<ConvertRequest>) => {
  const { name, bytes, modality } = e.data;
  post({ type: 'started' });
  let last = 0;
  try {
    const result = await convertVolumeFile(name, bytes, {
      ...(modality ? { modality } : {}),
      onProgress: (done, total) => {
        // About forty updates per file are plenty for a progress line.
        if (done === total || done - last >= Math.max(1, Math.floor(total / 40))) {
          last = done;
          post({ type: 'progress', done, total });
        }
      },
    });
    // The voxels move to the page; the DICOM files go as Blobs.
    post({ type: 'done', result: forPage(result) }, [result.volume.voxels.buffer as ArrayBuffer]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
