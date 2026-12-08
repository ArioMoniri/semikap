import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The user prefs (model folder choice, Hugging Face token) are read from
 * localStorage when the app store is created. Their key used to be declared
 * after the store, so the read failed and every reload started from the
 * defaults (and the next change overwrote what was saved).
 */

function memoryStorage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('user prefs', () => {
  it('are read back when the store is created', async () => {
    const ls = memoryStorage({
      'tamias.userPrefs.v1': JSON.stringify({ huggingfaceToken: 'hf_saved', modelStorageChosen: true }),
    });
    vi.stubGlobal('window', { localStorage: ls, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('localStorage', ls);
    vi.resetModules();
    const { useAppStore } = await import('../src/lib/state/store');
    expect(useAppStore.getState().prefs).toMatchObject({ huggingfaceToken: 'hf_saved', modelStorageChosen: true });
    // A change keeps what was saved and adds to it, in the same place.
    useAppStore.getState().setPrefs({ modelDownloadDirName: 'weights' });
    expect(JSON.parse(ls.getItem('tamias.userPrefs.v1')!)).toMatchObject({
      huggingfaceToken: 'hf_saved',
      modelDownloadDirName: 'weights',
    });
  });
});
