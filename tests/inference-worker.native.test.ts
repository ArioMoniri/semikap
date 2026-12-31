/**
 * The segmentation worker asks for the native runtime (desktop app, issue #192 S4) and hands
 * on why it was not used, so the status bar can say so. Tiny made-up volumes; the session is
 * a stand-in.
 */
import { describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({
  api: null as unknown as InferenceApi,
  calls: [] as unknown[][],
}));

vi.mock('comlink', () => ({ expose: (a: InferenceApi) => (h.api = a) }));
vi.mock('../src/lib/inference/preprocess', () => ({
  preparePreprocessing: (_v: unknown, dims: [number, number, number]) => ({ data: new Float32Array(8), dims, spacing: [1, 1, 1] }),
}));
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (...args: unknown[]) => {
    h.calls.push(args);
    return {
      session: { inputNames: ['x'], outputNames: ['y'], release: async () => {} },
      provider: 'wasm',
      attempted: ['native', 'webgpu', 'webnn', 'wasm'],
      nativeError: 'the native runtime needs a float32 input tensor',
    };
  },
}));
vi.mock('../src/lib/inference/sliding-window', () => ({
  manifestWindowOptions: () => ({ patch: [2, 2, 2], overlap: 0.5, padding: { mode: 'constant', value: 0 } }),
  slidingWindowInference: async (_s: unknown, _d: Float32Array, dims: [number, number, number]) => ({
    mask: new Uint8Array(8),
    dims,
    numClasses: 2,
  }),
}));

await import('../src/workers/inference.worker');

const inputs = {
  voxels: new Int16Array(8),
  dims: [2, 2, 2],
  spacing: [1, 1, 1],
  origin: [0, 0, 0],
  modelBytes: new Uint8Array(1),
  manifest: { inference: { type: 'sliding_window', patch: [2, 2, 2], overlap: 0.5 } },
} as unknown as InferenceInputs;

describe('inference worker and the native runtime', () => {
  it('asks createSession for the native runtime, with the manifest preference', async () => {
    await h.api.run(inputs, () => {});
    expect(h.calls[0]![1]).toBe('auto');
    // The model kind goes with it, for the report Settings › Compute and the status bar show (issue #40).
    expect(h.calls[0]![2]).toEqual({ native: true, kind: 'segmentation' });
  });

  it('returns why the native runtime was not used, with the provider that ran', async () => {
    const r = await h.api.run(inputs, () => {});
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['native', 'webgpu', 'webnn', 'wasm']);
    expect(r.nativeError).toBe('the native runtime needs a float32 input tensor');
  });
});
