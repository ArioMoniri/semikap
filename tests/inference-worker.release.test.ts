/**
 * The inference worker frees its ONNX Runtime session and tensors after every run
 * (ported from the released line, v0.16.2 commit 48bb503, adapted to this app's worker:
 * the runtime comes from src/lib/inference/ort-runtime and the window options from
 * manifestWindowOptions; reorientation stays in the caller, src/lib/inference/orientation.ts).
 *
 * One worker serves many runs (the Batch tool and Run on images go case after case,
 * model after model). Without this, each run's session and its WebAssembly or GPU memory
 * stayed alive until garbage collection, which in the desktop app's web view can come
 * too late.
 *
 * The volumes are MADE UP and tiny (2 × 2 × 2): the tests count calls, not voxels.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({
  api: null as unknown as InferenceApi,
  release: vi.fn(async () => {}),
  swFail: false,
  runFail: false,
  windowOptions: [] as unknown[],
  created: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
  outputs: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
}));

vi.mock('comlink', () => ({ expose: (a: InferenceApi) => (h.api = a) }));

vi.mock('../src/lib/inference/preprocess', () => ({
  preparePreprocessing: (_v: unknown, dims: [number, number, number]) => ({
    data: new Float32Array(dims[0] * dims[1] * dims[2]),
    dims,
    spacing: [1, 1, 1],
  }),
}));

vi.mock('../src/lib/inference/ort-runtime', () => ({
  ort: {
    Tensor: class {
      dispose = vi.fn();
      constructor(
        public type: string,
        public data: Float32Array,
        public dims: number[]
      ) {
        h.created.push(this);
      }
    },
  },
}));

vi.mock('../src/lib/inference/ort', () => ({
  createSession: async () => ({
    session: {
      inputNames: ['x'],
      outputNames: ['y'],
      release: h.release,
      // Whole-volume model: two classes, background everywhere, plus a second output.
      run: async (feeds: Record<string, { dims: number[] }>) => {
        if (h.runFail) throw new Error('run failed');
        const [, , Z, Y, X] = feeds.x!.dims as [number, number, number, number, number];
        const y = { data: new Float32Array(2 * X * Y * Z), dims: [1, 2, Z, Y, X], dispose: vi.fn() };
        const extra = { data: new Float32Array(1), dims: [1], dispose: vi.fn() };
        h.outputs.push(y, extra);
        return { y, extra };
      },
    },
    provider: 'wasm',
    attempted: ['wasm'],
  }),
}));

vi.mock('../src/lib/inference/sliding-window', () => ({
  manifestWindowOptions: (inf: unknown) => {
    h.windowOptions.push(inf);
    return { patch: [2, 2, 2], overlap: 0.5, padding: { mode: 'constant', value: 0 } };
  },
  slidingWindowInference: async (_s: unknown, _d: Float32Array, dims: [number, number, number]) => {
    if (h.swFail) throw new Error('boom');
    return { mask: new Uint8Array(dims[0] * dims[1] * dims[2]), dims, numClasses: 2 };
  },
}));

await import('../src/workers/inference.worker');

const inputs = (inference: unknown): InferenceInputs =>
  ({
    voxels: new Int16Array(8),
    dims: [2, 2, 2],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    modelBytes: new Uint8Array(1),
    manifest: { inference },
  }) as unknown as InferenceInputs;

const sliding = { type: 'sliding_window', patch: [2, 2, 2], overlap: 0.5 };
const whole = { type: 'whole' };

describe('inference worker: session and tensors are released after every run', () => {
  beforeEach(() => {
    h.release.mockClear();
    h.swFail = false;
    h.runFail = false;
    h.windowOptions.length = 0;
    h.created.length = 0;
    h.outputs.length = 0;
  });

  it('releases the session after every sliding-window run, and still passes the manifest window on', async () => {
    const r = await h.api.run(inputs(sliding), () => {});
    await h.api.run(inputs(sliding), () => {});
    expect(h.release).toHaveBeenCalledTimes(2);
    expect(h.windowOptions).toEqual([sliding, sliding]);
    expect(r.mask.length).toBe(8);
  });

  it('releases the session when the sliding window throws', async () => {
    h.swFail = true;
    await expect(h.api.run(inputs(sliding), () => {})).rejects.toThrow('boom');
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('whole-volume run: disposes the input and every output tensor, then releases the session', async () => {
    const r = await h.api.run(inputs(whole), () => {});
    expect(Array.from(r.mask)).toEqual(new Array(8).fill(0));
    expect(h.created).toHaveLength(1);
    expect(h.created[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(h.outputs).toHaveLength(2);
    for (const t of h.outputs) expect(t.dispose).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('whole-volume run that fails: the input tensor is disposed and the session released', async () => {
    h.runFail = true;
    await expect(h.api.run(inputs(whole), () => {})).rejects.toThrow('run failed');
    expect(h.created[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('a session that fails to release does not fail the run', async () => {
    h.release.mockRejectedValueOnce(new Error('already released'));
    await expect(h.api.run(inputs(sliding), () => {})).resolves.toMatchObject({ provider: 'wasm' });
  });
});
