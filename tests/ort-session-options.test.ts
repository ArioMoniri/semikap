/**
 * Session options per provider (ported from the released line, v0.16.2 commit cde97b3).
 *
 * On the WASM provider ONNX Runtime's CPU memory arena and memory-pattern planner grow
 * the WebAssembly heap to its high-water mark and never give it back. With 3-D models
 * that took the Linux desktop app's web view past its memory limit, which kills the page.
 * So a WASM session is created with both turned off; WebGPU and WebNN sessions are not
 * touched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  // configureOrt reads the worker's global scope; Node has none named `self`.
  vi.stubGlobal('self', { crossOriginIsolated: false, navigator: { hardwareConcurrency: 4 } });
  // A browser that grants a WebGPU adapter, so the GPU backends are tried (backend-plan.ts webChain).
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, gpu: { requestAdapter: async () => ({}) } });
  return {
    calls: [] as Array<{ provider: string; options: Record<string, unknown> }>,
    failing: new Set<string>(),
  };
});

vi.mock('../src/lib/inference/ort-runtime', () => ({
  ort: {
    env: { wasm: {}, logLevel: 'warning' },
    InferenceSession: {
      create: async (_bytes: Uint8Array, options: { executionProviders: string[] } & Record<string, unknown>) => {
        const provider = options.executionProviders[0]!;
        h.calls.push({ provider, options });
        if (h.failing.has(provider)) throw new Error(`${provider} unavailable`);
        return { provider };
      },
    },
  },
}));

const { createSession } = await import('../src/lib/inference/ort');

describe('createSession: provider options', () => {
  beforeEach(() => {
    h.calls.length = 0;
    h.failing.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('turns off the CPU memory arena and memory patterns on WASM', async () => {
    const r = await createSession(new Uint8Array(1), 'wasm');
    expect(r.provider).toBe('wasm');
    expect(h.calls[0]!.options).toMatchObject({ executionProviders: ['wasm'], enableCpuMemArena: false, enableMemPattern: false });
  });

  it('leaves WebGPU and WebNN sessions as they were', async () => {
    h.failing.add('webgpu');
    h.failing.add('webnn');
    // WebNN is tried only when a manifest asks for it (issue #40), ahead of WebGPU.
    const r = await createSession(new Uint8Array(1), 'webnn');
    expect(r.attempted).toEqual(['webnn', 'webgpu', 'wasm']);
    expect(h.calls.map((c) => c.provider)).toEqual(['webnn', 'webgpu', 'wasm']);
    for (const c of h.calls.slice(0, 2)) {
      expect(c.options).not.toHaveProperty('enableCpuMemArena');
      expect(c.options).not.toHaveProperty('enableMemPattern');
      expect(c.options).toEqual({ executionProviders: [c.provider], graphOptimizationLevel: 'all' });
    }
    expect(h.calls[2]!.options).toEqual({
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      enableCpuMemArena: false,
      enableMemPattern: false,
    });
    // Each failure is in the report, in words, with ONNX Runtime's message as the detail.
    expect(r.report.fallbacks.map((f) => [f.backend, f.detail])).toEqual([
      ['webnn', 'webnn unavailable'],
      ['webgpu', 'webgpu unavailable'],
    ]);
  });

  it('the default order is WebGPU, then WASM (no WebNN unless asked)', async () => {
    h.failing.add('webgpu');
    const r = await createSession(new Uint8Array(1));
    expect(h.calls.map((c) => c.provider)).toEqual(['webgpu', 'wasm']);
    expect(r.report).toMatchObject({ provider: 'wasm', gpu: false, threads: 1 });
  });

  it('hands weights in separate files to every provider from memory', async () => {
    const data = new Uint8Array([1, 2, 3]);
    await createSession(new Uint8Array(1), 'auto', { externalData: [{ path: 'w.bin', data }] });
    expect(h.calls[0]!.options).toMatchObject({ executionProviders: ['webgpu'], externalData: [{ path: 'w.bin', data }] });
  });
});
