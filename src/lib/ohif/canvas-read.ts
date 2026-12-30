/**
 * The draw check's pixels, read in a worker (#240).
 *
 * On CI's software graphics, getImageData on the page's small copy of the
 * viewer's canvas waited ~100 ms for the graphics process (createImageBitmap
 * and drawImage are lazy; the read is where the wait lands). The page now
 * makes the small copy (an ImageBitmap) and moves it to a worker, which
 * draws it on its own OffscreenCanvas and reads it there: the wait is on
 * the worker's thread. The pixels come back as a moved ArrayBuffer.
 *
 * Both sides are here: `answerRead` is what the worker does
 * (src/workers/canvas-read.worker.ts), `createPixelReader` what the page does.
 */

export interface ReadRequest {
  id: number;
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export type ReadAnswer =
  | { id: number; rgba: ArrayBuffer }
  /** This worker has no OffscreenCanvas 2d (Safari before 16.4): the page reads instead. */
  | { id: number; error: 'unsupported' }
  | { id: number; error: 'failed' };

interface Surface {
  canvas: { width: number; height: number };
  ctx: {
    clearRect(x: number, y: number, w: number, h: number): void;
    drawImage(image: ImageBitmap, x: number, y: number, w: number, h: number): void;
    getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  };
}

/** The worker's side: one reusable canvas, made by `make` (null when the worker has no OffscreenCanvas). */
export function workerReader(make: ((w: number, h: number) => Surface | null) | null) {
  let surface: Surface | null = null;
  return (req: ReadRequest): { answer: ReadAnswer; transfer: Transferable[] } => {
    const { id, bitmap, width, height } = req;
    try {
      if (!make) return { answer: { id, error: 'unsupported' }, transfer: [] };
      if (!surface || surface.canvas.width !== width || surface.canvas.height !== height) surface = make(width, height);
      if (!surface) return { answer: { id, error: 'unsupported' }, transfer: [] };
      surface.ctx.clearRect(0, 0, width, height);
      surface.ctx.drawImage(bitmap, 0, 0, width, height);
      const rgba = surface.ctx.getImageData(0, 0, width, height).data;
      const buffer = rgba.buffer as ArrayBuffer;
      return { answer: { id, rgba: buffer }, transfer: [buffer] };
    } catch {
      return { answer: { id, error: 'failed' }, transfer: [] };
    } finally {
      bitmap.close?.();
    }
  };
}

/** What a read gives the page: the pixels; `unsupported` (read on the page instead); null (no answer: do not judge this time). */
export type PixelRead = Uint8ClampedArray | 'unsupported' | null;

export interface PixelReader {
  /** The bitmap moves to the worker (it cannot be used again here). */
  read(bitmap: ImageBitmap, width: number, height: number): Promise<PixelRead>;
}

interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message' | 'error', listener: (e: MessageEvent | Event) => void): void;
  terminate(): void;
}

/**
 * The page's side: one long-lived worker, made on first use by
 * `makeWorker` (null where there is none). A read with no answer within
 * `timeoutMs` gives null; a worker that fails to start, or cannot read,
 * makes this and every later read `unsupported`; one that fails after it
 * had answered gives null and is made again for the next read.
 */
export function createPixelReader(makeWorker: () => WorkerLike | null, timeoutMs = 2_000): PixelReader {
  let worker: WorkerLike | null | undefined;
  let unsupported = false;
  let answered = false;
  let next = 0;
  const pending = new Map<number, (r: PixelRead) => void>();
  const settleAll = (r: PixelRead) => {
    for (const done of pending.values()) done(r);
    pending.clear();
  };
  const start = (): WorkerLike | null => {
    if (worker !== undefined) return worker;
    try {
      worker = makeWorker();
    } catch {
      worker = null;
    }
    if (!worker) return null;
    const w = worker;
    w.addEventListener('message', (e) => {
      const a = (e as MessageEvent<ReadAnswer>).data;
      const done = pending.get(a.id);
      if (!done) return;
      pending.delete(a.id);
      answered = true;
      if ('rgba' in a) done(new Uint8ClampedArray(a.rgba));
      else if (a.error === 'unsupported') {
        unsupported = true;
        done('unsupported');
      } else done(null);
    });
    // A worker that could not load (before any answer) is like none; one that fails later gives no pixels this time.
    w.addEventListener('error', () => {
      const before = !answered;
      if (before) unsupported = true;
      // A worker that had worked is made again on the next read.
      worker = before ? null : undefined;
      answered = false;
      try {
        w.terminate();
      } catch {
        /* gone */
      }
      settleAll(before ? 'unsupported' : null);
    });
    return w;
  };
  return {
    read(bitmap, width, height) {
      const w = unsupported ? null : start();
      if (!w) {
        bitmap.close?.();
        return Promise.resolve('unsupported');
      }
      const id = ++next;
      return new Promise<PixelRead>((resolve) => {
        const timer = setTimeout(() => {
          if (pending.delete(id)) resolve(null);
        }, timeoutMs);
        pending.set(id, (r) => {
          clearTimeout(timer);
          resolve(r);
        });
        try {
          w.postMessage({ id, bitmap, width, height } satisfies ReadRequest, [bitmap]);
        } catch {
          pending.delete(id);
          clearTimeout(timer);
          unsupported = true;
          resolve('unsupported');
        }
      });
    },
  };
}
