/// <reference lib="webworker" />
/**
 * Reads the pixels of the draw check's small copy of the viewer's canvas
 * (#240), so the wait for the graphics process is on this thread, not the
 * page's. See src/lib/ohif/canvas-read.ts.
 */
import { workerReader, type ReadRequest } from '../lib/ohif/canvas-read';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const Offscreen = (scope as unknown as { OffscreenCanvas?: typeof OffscreenCanvas }).OffscreenCanvas;

const answer = workerReader(
  Offscreen
    ? (w, h) => {
        const canvas = new Offscreen(w, h);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        return ctx ? { canvas, ctx } : null;
      }
    : null
);

scope.onmessage = (e: MessageEvent<ReadRequest>) => {
  const { answer: a, transfer } = answer(e.data);
  scope.postMessage(a, transfer);
};
