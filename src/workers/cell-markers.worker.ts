/// <reference lib="webworker" />
/**
 * Cell marker worker (#369): draws the viewer's GPU cell layers on its
 * OffscreenCanvas. Making the WebGL context, compiling the shaders,
 * uploading millions of points and drawing them all happen here, and so
 * does a software compositor's read-back of each frame, so none of it is a
 * main-thread task. Views are drawn once per frame, the latest one only.
 */
import { createCellRenderer, type CellRenderer } from '../lib/pathology/cell-gl';
import type { CellReply, CellRequest } from '../lib/pathology/cell-protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: CellReply) => scope.postMessage(m);

let renderer: CellRenderer | null = null;
let next: Extract<CellRequest, { type: 'draw' }> | null = null;
let frame = 0;

const drawLatest = () => {
  frame = 0;
  const v = next;
  next = null;
  if (!v || !renderer) return;
  post({ type: 'drawn', seq: v.seq, ...renderer.draw(v.m, v.w, v.h, v.bw, v.bh) });
};

scope.onmessage = (e: MessageEvent<CellRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    const t = performance.now();
    renderer = createCellRenderer(m.canvas, { uploaded: () => post({ type: 'uploaded' }), failed: () => post({ type: 'failed' }) });
    post({ type: 'ready', ok: renderer !== null, contextMs: performance.now() - t });
  } else if (m.type === 'layer') {
    renderer?.setLayer(m.key, m.cells, m.style);
  } else if (m.type === 'visible') {
    renderer?.setVisible(m.key, m.visible);
  } else if (m.type === 'draw') {
    next = m;
    if (!frame) frame = typeof scope.requestAnimationFrame === 'function' ? scope.requestAnimationFrame(drawLatest) : (setTimeout(drawLatest, 0) as unknown as number);
  }
};
