/**
 * createSession with the native runtime (issue #192, S4): tried first in the desktop app
 * for the segmentation worker, and any failure there falls back to onnxruntime-web
 * (WebGPU, WebNN, WASM as before) with the reason kept for the status bar.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  vi.stubGlobal('self', { crossOriginIsolated: false, navigator: { hardwareConcurrency: 4 } });
  // A web view that grants a WebGPU adapter: the web chain is WebGPU, then WASM (issue #40).
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, gpu: { requestAdapter: async () => ({}) } });
  return {
    desktop: true,
    native: 'ok' as 'ok' | 'null' | 'throws',
    nativeCalls: 0,
    webCalls: [] as string[],
    cpuOnly: [] as boolean[],
    gpu: 'auto' as 'auto' | 'off',
  };
});

vi.mock('../src/lib/inference/ort-runtime', () => ({
  ort: {
    env: { wasm: {}, logLevel: 'warning' },
    InferenceSession: {
      create: async (_b: Uint8Array, o: { executionProviders: string[] }) => {
        const p = o.executionProviders[0]!;
        h.webCalls.push(p);
        if (p !== 'wasm') throw new Error(`${p} unavailable`);
        return { web: p };
      },
    },
  },
}));

vi.mock('../src/lib/inference/compute-pref', () => ({ gpuPref: async () => h.gpu }));

vi.mock('../src/lib/inference/native-backend', () => ({
  inDesktopOrigin: () => h.desktop,
  createNativeSession: async (_b: Uint8Array, o?: { cpuOnly?: boolean }) => {
    h.nativeCalls++;
    h.cpuOnly.push(!!o?.cpuOnly);
    if (h.native === 'throws') throw new Error('ONNX Runtime could not load the model: opset 23');
    if (h.native === 'null') return null;
    return { inputNames: ['x'], outputNames: ['y'], description: 'ONNX Runtime (native, 4 threads)', run: vi.fn(), release: vi.fn() };
  },
}));

const { createSession } = await import('../src/lib/inference/ort');

describe('createSession: native runtime in the desktop app', () => {
  beforeEach(() => {
    h.desktop = true;
    h.native = 'ok';
    h.nativeCalls = 0;
    h.webCalls.length = 0;
    h.cpuOnly.length = 0;
    h.gpu = 'auto';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('runs natively when asked for and available, without touching onnxruntime-web', async () => {
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('native');
    expect(r.attempted).toEqual(['native']);
    expect(h.webCalls).toEqual([]);
  });

  it('every model kind tries it in the desktop app (issue #40); a caller can opt out', async () => {
    const r = await createSession(new Uint8Array(1), 'auto', { kind: 'sam' });
    expect(r.provider).toBe('native');
    expect(h.nativeCalls).toBe(1);
    const w = await createSession(new Uint8Array(1), 'auto', { native: false });
    expect(w.provider).toBe('wasm');
    expect(h.nativeCalls).toBe(1);
  });

  it('is not tried in a browser', async () => {
    h.desktop = false;
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['webgpu', 'wasm']);
    expect(h.nativeCalls).toBe(0);
    expect(r.report.fallbacks.some((f) => f.backend === 'native')).toBe(false);
  });

  it('a runtime that does not load falls back to the web view, and the report says why', async () => {
    h.native = 'null';
    const r = await createSession(new Uint8Array(1), 'auto', { native: true, kind: 'segmentation' });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['native', 'webgpu', 'wasm']);
    expect(r.report.fallbacks[0]).toEqual({ backend: 'native', reason: "the app's native runtime did not load" });
  });

  it('a model the native runtime refuses falls back to WASM and says why', async () => {
    h.native = 'throws';
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['native', 'webgpu', 'wasm']);
    expect(r.nativeError).toMatch(/opset 23/);
    expect(r.report.fallbacks[0]).toEqual({ backend: 'native', reason: 'it could not load the model: opset 23' });
  });

  it('a manifest that asks for a GPU gets the native runtime first, which has its own GPU providers', async () => {
    const r = await createSession(new Uint8Array(1), 'webgpu', { native: true });
    expect(h.nativeCalls).toBe(1);
    expect(r.provider).toBe('native');
  });

  it('a manifest that asks for WASM stays on the CPU in the web view', async () => {
    const r = await createSession(new Uint8Array(1), 'wasm', { native: true });
    expect(h.nativeCalls).toBe(0);
    expect(r.attempted).toEqual(['wasm']);
  });

  it('Settings › Compute › Graphics card: Off asks the native runtime for its CPU provider, and the web view for WASM', async () => {
    h.gpu = 'off';
    await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(h.cpuOnly).toEqual([true]);
    h.desktop = false;
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.attempted).toEqual(['wasm']);
    expect(r.report.fallbacks[0]).toEqual({ backend: 'webgpu', reason: 'the graphics card is turned off in Settings' });
  });

  it('a model with weights in separate files skips the native runtime, and says why', async () => {
    const r = await createSession(new Uint8Array(1), 'auto', {
      native: true,
      externalData: [{ path: 'w.bin', data: new Uint8Array(1) }],
    });
    expect(h.nativeCalls).toBe(0);
    expect(r.report.fallbacks[0]!.reason).toMatch(/weights are in separate files/);
  });
});
