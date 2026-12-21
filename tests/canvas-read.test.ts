import { describe, expect, it, vi } from 'vitest';
import { createPixelReader, workerReader, type ReadRequest } from '../src/lib/ohif/canvas-read';

/**
 * The draw check's pixels are read in a worker (#240): what the worker
 * answers, and what the page does when the worker is missing, cannot read,
 * fails or does not answer.
 */
const bitmap = () => ({ width: 4, height: 2, close: vi.fn() }) as unknown as ImageBitmap & { close: ReturnType<typeof vi.fn> };
const surface = (grey: number) => (w: number, h: number) => ({
  canvas: { width: w, height: h },
  ctx: {
    clearRect: () => undefined,
    drawImage: vi.fn(),
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({ data: new Uint8ClampedArray(cw * ch * 4).fill(grey) }),
  },
});

describe('the worker side', () => {
  it('draws the copy on its own canvas, reads it, moves the pixels back and lets the copy go', () => {
    const read = workerReader(surface(120));
    const b = bitmap();
    const { answer, transfer } = read({ id: 7, bitmap: b, width: 4, height: 2 });
    expect(answer.id).toBe(7);
    expect('rgba' in answer && new Uint8Array(answer.rgba)).toEqual(new Uint8Array(32).fill(120));
    expect(transfer).toHaveLength(1);
    expect(b.close).toHaveBeenCalled();
  });

  it('says "unsupported" without an OffscreenCanvas 2d, and "failed" when the read throws', () => {
    expect(workerReader(null)({ id: 1, bitmap: bitmap(), width: 4, height: 2 }).answer).toEqual({ id: 1, error: 'unsupported' });
    expect(workerReader(() => null)({ id: 2, bitmap: bitmap(), width: 4, height: 2 }).answer).toEqual({ id: 2, error: 'unsupported' });
    const broken = workerReader(() => ({ canvas: { width: 4, height: 2 }, ctx: { clearRect() {}, drawImage() {}, getImageData: () => { throw new Error('lost'); } } }));
    expect(broken({ id: 3, bitmap: bitmap(), width: 4, height: 2 }).answer).toEqual({ id: 3, error: 'failed' });
  });
});

/** A worker in this thread that answers with `workerReader`, after `delay` ms (never with Infinity). */
function fakeWorker(opts: { grey?: number; delay?: number; make?: Parameters<typeof workerReader>[0] } = {}) {
  const listeners: Record<string, ((e: unknown) => void)[]> = { message: [], error: [] };
  const answer = workerReader(opts.make === undefined ? surface(opts.grey ?? 120) : opts.make);
  const w = {
    posted: 0,
    terminated: false,
    postMessage(m: ReadRequest, transfer: Transferable[]) {
      w.posted++;
      expect(transfer).toEqual([m.bitmap]);
      if (opts.delay === Infinity) return;
      setTimeout(() => listeners.message!.forEach((l) => l({ data: answer(m).answer })), opts.delay ?? 0);
    },
    addEventListener(type: string, l: (e: unknown) => void) {
      listeners[type]!.push(l);
    },
    terminate() {
      w.terminated = true;
    },
    fail() {
      listeners.error!.forEach((l) => l(new Event('error')));
    },
  };
  return w;
}

describe('the page side', () => {
  it('gets the pixels from one long-lived worker, each answer to its own read', async () => {
    const w = fakeWorker({ grey: 200 });
    const make = vi.fn(() => w);
    const reader = createPixelReader(make);
    const [a, b] = await Promise.all([reader.read(bitmap(), 4, 2), reader.read(bitmap(), 2, 2)]);
    expect(a).toEqual(new Uint8ClampedArray(32).fill(200));
    expect(b).toEqual(new Uint8ClampedArray(16).fill(200));
    await reader.read(bitmap(), 4, 2);
    expect(make).toHaveBeenCalledTimes(1);
    expect(w.posted).toBe(3);
  });

  it('gives null when the worker does not answer in time, and does not hang', async () => {
    const reader = createPixelReader(() => fakeWorker({ delay: Infinity }), 50);
    const t = Date.now();
    expect(await reader.read(bitmap(), 4, 2)).toBeNull();
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it('says "unsupported" with no worker, a worker that cannot be made, or one without OffscreenCanvas', async () => {
    const b = bitmap();
    expect(await createPixelReader(() => null).read(b, 4, 2)).toBe('unsupported');
    expect(b.close).toHaveBeenCalled();
    expect(
      await createPixelReader(() => {
        throw new Error('refused');
      }).read(bitmap(), 4, 2)
    ).toBe('unsupported');
    const noCanvas = fakeWorker({ make: null });
    const make = vi.fn(() => noCanvas);
    const reader = createPixelReader(make);
    expect(await reader.read(bitmap(), 4, 2)).toBe('unsupported');
    // From then on the page reads itself, without asking the worker again.
    expect(await reader.read(bitmap(), 4, 2)).toBe('unsupported');
    expect(noCanvas.posted).toBe(1);
  });

  it('treats a worker that fails before any answer as none, and one that fails later as no answer this time', async () => {
    const early = fakeWorker({ delay: Infinity });
    const r1 = createPixelReader(() => early);
    const p = r1.read(bitmap(), 4, 2);
    early.fail();
    expect(await p).toBe('unsupported');
    expect(early.terminated).toBe(true);
    expect(await r1.read(bitmap(), 4, 2)).toBe('unsupported');

    let delay = 0;
    const workers: ReturnType<typeof fakeWorker>[] = [];
    const r2 = createPixelReader(() => {
      const w = fakeWorker({ delay });
      workers.push(w);
      return w;
    });
    expect(await r2.read(bitmap(), 4, 2)).toBeInstanceOf(Uint8ClampedArray);
    delay = Infinity;
    workers[0]!.postMessage = function (this: unknown) {
      setTimeout(() => workers[0]!.fail(), 0);
    } as never;
    expect(await r2.read(bitmap(), 4, 2)).toBeNull();
    // A new worker is made for the next read.
    delay = 0;
    expect(await r2.read(bitmap(), 4, 2)).toBeInstanceOf(Uint8ClampedArray);
    expect(workers).toHaveLength(2);
  });
});
