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
    const r = await createSession(new Uint8Array(1));
    expect(r.attempted).toEqual(['webgpu', 'webnn', 'wasm']);
    expect(h.calls.map((c) => c.provider)).toEqual(['webgpu', 'webnn', 'wasm']);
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
  });
});
