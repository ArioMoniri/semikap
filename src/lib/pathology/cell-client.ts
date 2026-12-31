/**
 * The viewer's side of the cell worker (#369): a canvas whose drawing is
 * handed to the worker (transferControlToOffscreen), layers sent to it
 * without a copy, and a view posted per frame. The main thread's cost per
 * frame is one small message, whatever the number of cells and whatever
 * the GPU.
 *
 * Null where the browser cannot hand a canvas to a worker: the viewer then
 * draws the points with the 2D layer.
 */
import { watchWorker } from '../diagnostics/crash-log';
import type { CellFrame, CellStyle } from './cell-gl';
import type { CellPart } from './cell-markers';
import { cellPartBuffers, type CellReply, type CellRequest } from './cell-protocol';
import type { Affine } from './view-transform';

export interface CellClientEvents {
  /** Every layer sent so far is on the GPU. */
  uploaded(): void;
  /** The GPU cannot draw the layers after all (no WebGL2 in the worker, or the shaders did not link). */
  failed(): void;
  /** The worker drew view `seq`. */
  drawn(seq: number, frame: CellFrame): void;
  /** The worker made its WebGL context in `ms`. */
  ready(ms: number): void;
}

export interface CellClient {
  /** The canvas the worker draws on, to put over the slide. */
  readonly canvas: HTMLCanvasElement;
  setLayer(key: string, cells: CellPart | null, style?: CellStyle): void;
  setVisible(key: string, visible: boolean): void;
  /** Layers sent and not yet on the GPU. */
  uploading(): boolean;
  /** Ask for the view to be drawn; returns its number. */
  draw(m: Affine, w: number, h: number, bw: number, bh: number): number;
  destroy(): void;
}

export function createCellClient(events: CellClientEvents): CellClient | null {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  const canvas = document.createElement('canvas');
  if (typeof canvas.transferControlToOffscreen !== 'function') return null;
  let worker: Worker;
  let offscreen: OffscreenCanvas;
  try {
    offscreen = canvas.transferControlToOffscreen();
    worker = watchWorker(new Worker(new URL('../../workers/cell-markers.worker.ts', import.meta.url), { type: 'module' }), 'cell-markers');
  } catch {
    return null;
  }
  let pending = 0;
  let seq = 0;
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    pending = 0;
    events.failed();
  };
  const send = (m: CellRequest, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  worker.addEventListener('message', (e: MessageEvent<CellReply>) => {
    const m = e.data;
    if (m.type === 'ready') {
      if (m.ok) events.ready(m.contextMs);
      else fail();
    } else if (m.type === 'uploaded') {
      pending = 0;
      events.uploaded();
    } else if (m.type === 'failed') {
      fail();
    } else {
      const { seq: s, ms, drawn, inView, lod } = m;
      events.drawn(s, { ms, drawn, inView, lod });
    }
  });
  worker.addEventListener('error', fail);
  send({ type: 'init', canvas: offscreen }, [offscreen]);
  return {
    canvas,
    setLayer(key, cells, style) {
      if (cells) pending++;
      // The arrays go to the worker: the viewer keeps the layer's other shapes, not these.
      send({ type: 'layer', key, cells, style }, cells ? cellPartBuffers(cells) : []);
    },
    setVisible(key, visible) {
      send({ type: 'visible', key, visible });
    },
    uploading() {
      return pending > 0;
    },
    draw(m, w, h, bw, bh) {
      seq++;
      send({ type: 'draw', seq, m, w, h, bw, bh });
      return seq;
    },
    destroy() {
      worker.terminate();
    },
  };
}
