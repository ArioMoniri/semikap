/**
 * createSession with the native runtime (issue #192, S4): tried first in the desktop app
 * for the segmentation worker, and any failure there falls back to onnxruntime-web
 * (WebGPU, WebNN, WASM as before) with the reason kept for the status bar.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  vi.stubGlobal('self', { crossOriginIsolated: false, navigator: { hardwareConcurrency: 4 } });
  return {
    desktop: true,
    native: 'ok' as 'ok' | 'null' | 'throws',
    nativeCalls: 0,
    webCalls: [] as string[],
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

vi.mock('../src/lib/inference/native-backend', () => ({
  inDesktopOrigin: () => h.desktop,
  createNativeSession: async () => {
    h.nativeCalls++;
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
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('runs natively when asked for and available, without touching onnxruntime-web', async () => {
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('native');
    expect(r.attempted).toEqual(['native']);
    expect(h.webCalls).toEqual([]);
  });

  it('is not tried unless the caller asks (SAM, pathology and foundation models stay in the web view)', async () => {
    const r = await createSession(new Uint8Array(1));
    expect(r.provider).toBe('wasm');
    expect(h.nativeCalls).toBe(0);
  });

  it('is not tried in a browser', async () => {
    h.desktop = false;
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['webgpu', 'webnn', 'wasm']);
    expect(h.nativeCalls).toBe(0);
  });

  it('a runtime that does not load falls back to WASM', async () => {
    h.native = 'null';
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['native', 'webgpu', 'webnn', 'wasm']);
  });

  it('a model the native runtime refuses falls back to WASM and says why', async () => {
    h.native = 'throws';
    const r = await createSession(new Uint8Array(1), 'auto', { native: true });
    expect(r.provider).toBe('wasm');
    expect(r.attempted).toEqual(['native', 'webgpu', 'webnn', 'wasm']);
    expect(r.nativeError).toMatch(/opset 23/);
  });

  it('a manifest that asks for a GPU provider keeps it', async () => {
    const r = await createSession(new Uint8Array(1), 'webgpu', { native: true });
    expect(h.nativeCalls).toBe(0);
    expect(r.attempted[0]).toBe('webgpu');
  });
});
