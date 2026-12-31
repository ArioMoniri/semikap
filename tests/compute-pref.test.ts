/**
 * Settings › Compute › Graphics card: Off (issue #40). The choice is the window's; workers ask
 * for it over a BroadcastChannel. Off keeps WebGPU out of the web chain with the reason.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gpuPref, readGpuPref, resetGpuPrefForTests, startGpuPrefResponder, writeGpuPref } from '../src/lib/inference/compute-pref';
import { webChain } from '../src/lib/inference/backend-plan';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

afterEach(() => {
  resetGpuPrefForTests();
  vi.unstubAllGlobals();
});

describe('the graphics-card preference', () => {
  it('is Automatic unless turned off, and is kept by the window', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(readGpuPref()).toBe('auto');
    writeGpuPref('off');
    expect(readGpuPref()).toBe('off');
    writeGpuPref('auto');
    expect(readGpuPref()).toBe('auto');
  });

  it('a worker (no localStorage) gets it from the window, and follows a change', async () => {
    const win = memoryStorage();
    win.setItem('tamias.compute.gpu', 'off');
    // The window answers from its own storage; this test runs both sides in one scope.
    const stop = startGpuPrefResponder(() => (win.getItem('tamias.compute.gpu') === 'off' ? 'off' : 'auto'));
    vi.stubGlobal('localStorage', undefined);
    try {
      expect(await gpuPref()).toBe('off');
      vi.stubGlobal('localStorage', win);
      writeGpuPref('auto');
      vi.stubGlobal('localStorage', undefined);
      await vi.waitFor(async () => expect(await gpuPref()).toBe('auto'));
    } finally {
      stop();
    }
  });

  it('a worker with no window to ask falls back to Automatic', async () => {
    vi.stubGlobal('localStorage', undefined);
    expect(await gpuPref(50)).toBe('auto');
  });

  it('Off leaves WebGPU out of the web chain, with the reason', () => {
    expect(webChain('auto', { api: true, adapter: true }, { gpuOff: true })).toEqual({
      chain: ['wasm'],
      skipped: [{ backend: 'webgpu', reason: 'the graphics card is turned off in Settings' }],
    });
  });
});
