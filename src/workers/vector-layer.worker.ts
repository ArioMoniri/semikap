/// <reference lib="webworker" />
/**
 * Vector layer worker (#258, slice V2): reads a reference or product
 * annotation file for the open slide, packs its shapes in typed arrays and
 * builds their grid index off the main thread, so a file of tens of
 * thousands of cells or regions never stalls the viewer. The arrays are
 * transferred back, not copied. One job per message.
 */
import { layerTransfer, loadVectorLayer, type VectorJob, type VectorMessage } from '../lib/pathology/vector-load';

const scope = self as unknown as DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<VectorJob>) => {
  loadVectorLayer(e.data).then(
    (layer) => scope.postMessage({ type: 'done', layer } satisfies VectorMessage, layerTransfer(layer)),
    (err: unknown) => scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) } satisfies VectorMessage),
  );
};
