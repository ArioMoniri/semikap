import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The user prefs (model folder choice) are read from localStorage when the
 * app store is created. v2 moved them to a new key: v1's folder choice is
 * carried over once, v1's Hugging Face token is dropped (tokens are kept per
 * profile now, see hf-token.test.ts) and the v1 key is removed.
 */

function memoryStorage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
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

async function storeWith(ls: ReturnType<typeof memoryStorage>) {
  vi.stubGlobal('window', { localStorage: ls, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('localStorage', ls);
  vi.resetModules();
  return (await import('../src/lib/state/store')).useAppStore;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('user prefs', () => {
  it('are read back from v2 when the store is created', async () => {
    const ls = memoryStorage({
      'tamias.userPrefs.v2': JSON.stringify({ modelStorageChosen: true }),
    });
    const useAppStore = await storeWith(ls);
    expect(useAppStore.getState().prefs).toMatchObject({ modelStorageChosen: true });
    // A change keeps what was saved and adds to it, in the same place.
    useAppStore.getState().setPrefs({ modelDownloadDirName: 'weights' });
    expect(JSON.parse(ls.getItem('tamias.userPrefs.v2')!)).toEqual({
      modelStorageChosen: true,
      modelDownloadDirName: 'weights',
    });
  });

  it('carry v1 folder prefs over to v2 and drop the v1 token', async () => {
    const ls = memoryStorage({
      'tamias.userPrefs.v1': JSON.stringify({
        huggingfaceToken: 'hf_oldtoken123456',
        modelDownloadDirName: 'weights',
        modelStorageChosen: true,
      }),
    });
    const useAppStore = await storeWith(ls);
    const prefs = useAppStore.getState().prefs as unknown as Record<string, unknown>;
    expect(prefs).toMatchObject({ modelDownloadDirName: 'weights', modelStorageChosen: true });
    expect(prefs).not.toHaveProperty('huggingfaceToken');
    expect(ls.getItem('tamias.userPrefs.v1')).toBeNull();
    expect(JSON.parse(ls.getItem('tamias.userPrefs.v2')!)).toEqual({
      modelDownloadDirName: 'weights',
      modelStorageChosen: true,
    });
    expect([...ls.map.values()].join('\n')).not.toContain('hf_oldtoken123456');
  });

  it('remove a v1 key left beside v2 without reading it', async () => {
    const ls = memoryStorage({
      'tamias.userPrefs.v1': JSON.stringify({
        huggingfaceToken: 'hf_oldtoken123456',
        modelDownloadDirName: 'old',
      }),
      'tamias.userPrefs.v2': JSON.stringify({ modelDownloadDirName: 'new' }),
    });
    const useAppStore = await storeWith(ls);
    expect(useAppStore.getState().prefs.modelDownloadDirName).toBe('new');
    expect(ls.getItem('tamias.userPrefs.v1')).toBeNull();
  });

  it('start from defaults when v1 is unreadable, and still remove it', async () => {
    const ls = memoryStorage({ 'tamias.userPrefs.v1': '{not json' });
    const useAppStore = await storeWith(ls);
    expect(useAppStore.getState().prefs.modelStorageChosen).toBe(false);
    expect(ls.getItem('tamias.userPrefs.v1')).toBeNull();
  });
});
