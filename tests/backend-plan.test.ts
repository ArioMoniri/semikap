/**
 * The one backend selector every model kind uses (issue #40): which backends are tried, in what
 * order, why one was skipped, and how the result reads in Settings and the status bar.
 */
import { describe, expect, it } from 'vitest';
import {
  BACKEND_KINDS,
  describeBackend,
  gpuProbe,
  kindLabel,
  webChain,
  wasmPlan,
  type BackendReport,
} from '../src/lib/inference/backend-plan';

describe('webChain: browser and PWA order', () => {
  it('WebGPU first when the browser grants an adapter, then WASM', () => {
    expect(webChain('auto', { api: true, adapter: true })).toEqual({ chain: ['webgpu', 'wasm'], skipped: [] });
  });

  it('skips WebGPU with a reason when there is no adapter or no WebGPU at all', () => {
    expect(webChain('auto', { api: true, adapter: false })).toEqual({
      chain: ['wasm'],
      skipped: [{ backend: 'webgpu', reason: 'the graphics card was not available' }],
    });
    expect(webChain('auto', { api: false, adapter: false })).toEqual({
      chain: ['wasm'],
      skipped: [{ backend: 'webgpu', reason: 'this browser does not offer WebGPU' }],
    });
  });

  it('a manifest that asks for WASM gets WASM only, and says so', () => {
    expect(webChain('wasm', { api: true, adapter: true })).toEqual({
      chain: ['wasm'],
      skipped: [{ backend: 'webgpu', reason: 'the model asks to run on the CPU' }],
    });
  });

  it('WebNN only when a manifest asks for it, ahead of WebGPU', () => {
    expect(webChain('webnn', { api: true, adapter: true }).chain).toEqual(['webnn', 'webgpu', 'wasm']);
    expect(webChain('auto', { api: true, adapter: true }).chain).not.toContain('webnn');
    expect(webChain('webgpu', { api: true, adapter: true }).chain).toEqual(['webgpu', 'wasm']);
  });

  it('always ends with WASM', () => {
    for (const p of ['auto', 'webgpu', 'webnn', 'wasm', 'native'] as const) {
      for (const adapter of [true, false]) expect(webChain(p, { api: adapter, adapter }).chain.at(-1)).toBe('wasm');
    }
  });
});

describe('wasmPlan: threads, else one thread and why', () => {
  it('multi-threaded SIMD when the page is cross-origin isolated (at most 8 threads)', () => {
    expect(wasmPlan({ isolated: true, cores: 4 })).toEqual({ threads: 4 });
    expect(wasmPlan({ isolated: true, cores: 32 })).toEqual({ threads: 8 });
  });
  it('single-threaded otherwise, with the reason', () => {
    expect(wasmPlan({ isolated: false, cores: 8 })).toEqual({
      threads: 1,
      reason: 'the page is not cross-origin isolated, so WASM runs on one thread',
    });
    expect(wasmPlan({ isolated: true, cores: undefined })).toEqual({ threads: 1 });
  });
});

describe('gpuProbe', () => {
  it('asks for an adapter, and treats a throw as no adapter', async () => {
    expect(await gpuProbe(undefined)).toEqual({ api: false, adapter: false });
    expect(await gpuProbe({ requestAdapter: async () => ({}) })).toEqual({ api: true, adapter: true });
    expect(await gpuProbe({ requestAdapter: async () => null })).toEqual({ api: true, adapter: false });
    expect(
      await gpuProbe({
        requestAdapter: async () => {
          throw new Error('GPU process crashed');
        },
      })
    ).toEqual({ api: true, adapter: false });
  });
});

const base = (r: Partial<BackendReport>): BackendReport => ({
  kind: 'segmentation',
  provider: 'wasm',
  gpu: false,
  fallbacks: [],
  at: 0,
  ...r,
});

describe('describeBackend: plain words for Settings and the status bar', () => {
  it('native GPU providers', () => {
    const d = describeBackend(
      base({ provider: 'native', gpu: true, native: { provider: 'coreml', label: 'CoreML', gpu: true, fallbacks: [], skipped: [] } })
    );
    expect(d.short).toBe('GPU (CoreML)');
    expect(d.line).toBe('Segmentation: GPU (CoreML)');
    expect(d.status).toBe('success');
  });

  it('says how much of the graph the GPU took when ONNX Runtime told us', () => {
    const d = describeBackend(
      base({
        kind: 'sam',
        provider: 'native',
        gpu: true,
        native: {
          provider: 'webgpu',
          label: 'WebGPU',
          gpu: true,
          placement: { nodes: [['WebGPU', 62], ['CPU', 7]], coreml: null },
          fallbacks: [],
          skipped: [],
        },
      })
    );
    expect(d.line).toBe('SAM: GPU (WebGPU)');
    expect(d.detail).toMatch(/62 of 69 graph steps on the GPU, 7 on the CPU/);
  });

  it('web view and browser WebGPU', () => {
    expect(describeBackend(base({ kind: 'sam', provider: 'webgpu', gpu: true })).line).toBe('SAM: WebGPU');
  });

  it('the CPU, and why the graphics card was not used', () => {
    const d = describeBackend(
      base({ provider: 'wasm', threads: 4, fallbacks: [{ backend: 'webgpu', reason: 'the graphics card was not available' }] })
    );
    expect(d.short).toBe('CPU, because the graphics card was not available');
    expect(d.line).toBe('Segmentation: CPU, because the graphics card was not available');
    expect(d.status).toBe('neutral');
    expect(d.detail).toMatch(/WASM, 4 threads/);
  });

  it('native CPU after a GPU provider refused the model', () => {
    const d = describeBackend(
      base({
        kind: 'pathology',
        provider: 'native',
        native: {
          provider: 'cpu',
          label: 'CPU',
          gpu: false,
          fallbacks: [{ provider: 'coreml', reason: 'CoreML does not support an operation in this model' }],
          skipped: [],
        },
      })
    );
    expect(d.line).toBe('Pathology: CPU, because CoreML does not support an operation in this model');
    expect(d.status).toBe('warning');
  });

  it('native CPU because the build or the computer has no GPU provider', () => {
    const d = describeBackend(
      base({
        provider: 'native',
        native: { provider: 'cpu', label: 'CPU', gpu: false, fallbacks: [], skipped: [{ provider: 'webgpu', reason: 'this build has no GPU provider for Linux' }] },
      })
    );
    expect(d.short).toBe('CPU, because this build has no GPU provider for Linux');
  });

  it('a native runtime without a provider report is its CPU provider', () => {
    expect(describeBackend(base({ provider: 'native' })).line).toBe('Segmentation: CPU (native runtime)');
  });

  it('a plain CPU run with no better option says just CPU', () => {
    expect(describeBackend(base({ provider: 'wasm', threads: 8 })).short).toBe('CPU');
  });

  it('every kind has a label', () => {
    for (const k of BACKEND_KINDS) expect(kindLabel(k)).toMatch(/^[A-Z]/);
  });
});
