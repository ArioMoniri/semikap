/**
 * The Hugging Face token is kept per profile: another profile sees none, and
 * deleting a profile removes its token with the rest of its data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: { clearViewer: () => undefined, isOpening: () => false },
}));
vi.mock('../src/lib/foundation/runtime', () => ({
  startedFoundationRuntime: () => ({ unload: async () => undefined }),
}));

const { setStorageEnv } = await import('../src/lib/fs/storage-probe');
const { createProfile, ensureLocalDefaultProfile, DEFAULT_PROFILE_ID } =
  await import('../src/lib/workspace/profiles');
const { hfTokenKey, loadHfToken, saveHfToken, useHfTokenStore } =
  await import('../src/lib/state/hf-token');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
const { memoryKV } = await import('../src/lib/state/profile-data');

function fakeLocalStorage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

let ls: ReturnType<typeof fakeLocalStorage>;

beforeEach(() => {
  ls = fakeLocalStorage();
  setStorageEnv({ localStorage: ls });
  useHfTokenStore.getState().showProfile(null);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('Hugging Face token per profile', () => {
  it("is kept under the profile's own key", () => {
    saveHfToken('alice', ' hf_aliceToken123 ');
    expect(ls.getItem(hfTokenKey('alice'))).toBe('hf_aliceToken123');
    expect(hfTokenKey('alice')).toMatch(/__u_alice$/);
    saveHfToken('alice', '');
    expect(ls.getItem(hfTokenKey('alice'))).toBeNull();
  });

  it("profile A's token is not visible in profile B", () => {
    const store = useHfTokenStore.getState();
    store.showProfile('alice');
    useHfTokenStore.getState().setToken('hf_aliceToken123');
    expect(useHfTokenStore.getState().token).toBe('hf_aliceToken123');

    useHfTokenStore.getState().showProfile('bob');
    expect(useHfTokenStore.getState().token).toBe('');
    expect(loadHfToken('bob')).toBe('');

    useHfTokenStore.getState().showProfile('alice');
    expect(useHfTokenStore.getState().token).toBe('hf_aliceToken123');
  });

  it('holds nothing without a profile', () => {
    useHfTokenStore.getState().setToken('hf_nobodyToken12');
    expect(useHfTokenStore.getState().token).toBe('hf_nobodyToken12');
    expect([...ls.map.keys()].some((k) => k.startsWith('tamias.hfToken'))).toBe(false);
    expect(loadHfToken(null)).toBe('');
  });

  it('is removed when its profile is deleted', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader', undefined, ls);
    saveHfToken(reader.id, 'hf_readerToken12');
    saveHfToken(DEFAULT_PROFILE_ID, 'hf_localToken123');

    await deleteProfileAndData(reader.id, {
      data: memoryKV(),
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });

    expect(ls.getItem(hfTokenKey(reader.id))).toBeNull();
    expect(loadHfToken(reader.id)).toBe('');
    expect(loadHfToken(DEFAULT_PROFILE_ID)).toBe('hf_localToken123');
  });
});
