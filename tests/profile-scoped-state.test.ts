/**
 * Recent files and foundation-model state belong to a profile: migrated once
 * from the old shared keys into the default Local profile, shown per profile
 * on a switch, and removed with the profile. localStorage is faked through
 * the storage probe; without it everything lives in memory for the session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecentFile } from '../src/lib/state/recent-files';

const fake = vi.hoisted(() => ({ cleared: 0, unloaded: [] as string[] }));
vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: {
    clearViewer: () => void fake.cleared++,
    isOpening: () => false,
  },
}));
vi.mock('../src/lib/foundation/runtime', () => ({
  startedFoundationRuntime: () => ({
    unload: async (id: string) => {
      fake.unloaded.push(id);
    },
  }),
}));

const { setStorageEnv, sessionKV } = await import('../src/lib/fs/storage-probe');
const { createProfile, DEFAULT_PROFILE_ID, ensureLocalDefaultProfile, listProfiles, profileScope } = await import(
  '../src/lib/workspace/profiles'
);
const { loadRecentFiles, saveRecentFiles } = await import('../src/lib/state/recent-files');
const { migrateFoundationCache, migrateModelCache, migrateRecentFiles, migrateSharedProfileData } = await import(
  '../src/lib/state/profile-migration'
);
const {
  addStoredFoundationModel,
  downloadForProfile,
  loadFoundationSettings,
  removeStoredFoundationModel,
  saveFoundationSettings,
  storedFoundationModels,
} = await import('../src/lib/foundation/profile-state');
const { useAppStore } = await import('../src/lib/state/store');
const { listLicenseAcks, setLicenseAck } = await import('../src/lib/foundation/license-ack');
const { recommendedFoundationModels } = await import('../src/lib/registry/recommended');
const { useBenchmarkStore } = await import('../src/lib/state/benchmarkStore');
const { useFoundationStore } = await import('../src/lib/foundation/store');
const { startProfileSwitchReset } = await import('../src/lib/state/profile-switch');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
const { addProfileModel, visibleCachedModels } = await import('../src/lib/state/model-cache-index');
const { clearProfileData, memoryKV, saveOpenStudy, loadOpenStudy } = await import('../src/lib/state/profile-data');
const { readFileChoice, writeFileChoice } = await import('../src/lib/benchmark/file-choice-store');

/** A localStorage stand-in (getItem/setItem/removeItem/key/length). */
function fakeLocalStorage(opts: { refuseWrites?: boolean } = {}) {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (opts.refuseWrites) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function file(name: string, at: string, kind: RecentFile['kind'] = 'image'): RecentFile {
  return { id: `${at}-${name}`, kind, name, path: name, bytes: name.length, loadedAt: at };
}

const foundationModel = (id: string, sha256: string) =>
  ({
    id,
    label: `${id} 1.0`,
    manifest: { name: id, version: '1.0', task: 'embedding' },
    info: { sha256, provider: 'wasm', attempted: ['wasm'], loadMs: 1, runtime: 'ort' },
  }) as never;

let ls: ReturnType<typeof fakeLocalStorage>;

beforeEach(() => {
  ls = fakeLocalStorage();
  setStorageEnv({ localStorage: ls });
  fake.cleared = 0;
  fake.unloaded = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  setStorageEnv(null);
  vi.restoreAllMocks();
});

describe('migration of shared data into the default profile', () => {
  it('moves the old shared recent files to Local once, and a second run changes nothing', () => {
    const old = [file('ct.nii.gz', '2026-01-02T00:00:00Z'), file('m.onnx', '2026-01-01T00:00:00Z', 'model')];
    ls.setItem('tamias.recentFiles.v1', JSON.stringify(old));

    expect(migrateRecentFiles()).toBe(2);
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['ct.nii.gz', 'm.onnx']);
    expect(ls.getItem('tamias.recentFiles.v1')).toBeNull();
    const after = new Map(ls.map);

    expect(migrateRecentFiles()).toBe(0);
    expect(new Map(ls.map)).toEqual(after);
  });

  it('merges with what Local already has instead of replacing it, and keeps no duplicates', () => {
    const shared = file('ct.nii.gz', '2026-01-02T00:00:00Z');
    saveRecentFiles(DEFAULT_PROFILE_ID, [file('newer.dcm', '2026-02-01T00:00:00Z'), shared]);
    ls.setItem('tamias.recentFiles.v1', JSON.stringify([shared, file('older.nii', '2025-12-01T00:00:00Z')]));
    migrateRecentFiles();
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['newer.dcm', 'ct.nii.gz', 'older.nii']);
  });

  it('adds nothing twice when the old list shows up again (an older app version wrote it)', () => {
    ls.setItem('tamias.recentFiles.v1', JSON.stringify([file('a.nii', '2026-01-01T00:00:00Z')]));
    migrateRecentFiles();
    ls.setItem('tamias.recentFiles.v1', JSON.stringify([file('a.nii', '2026-01-01T00:00:00Z'), file('b.nii', '2026-01-05T00:00:00Z')]));
    expect(migrateRecentFiles()).toBe(1);
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['b.nii', 'a.nii']);
  });

  it('keeps the old list while the browser refuses to store Local\'s copy', () => {
    const full = fakeLocalStorage({ refuseWrites: true });
    full.map.set('tamias.recentFiles.v1', JSON.stringify([file('a.nii', '2026-01-01T00:00:00Z')]));
    setStorageEnv({ localStorage: full });
    expect(migrateRecentFiles()).toBe(1);
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['a.nii']);
    expect(full.map.has('tamias.recentFiles.v1')).toBe(true);
  });

  it('gives foundation models stored before profiles to Local only, once', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    const listing = vi.fn(async () => ['org_enc@main#fp32', 'org_vlm@main#q4']);

    expect(await migrateFoundationCache(listing)).toBe(2);
    expect(storedFoundationModels(DEFAULT_PROFILE_ID)).toEqual(['org_enc@main#fp32', 'org_vlm@main#q4']);
    expect(storedFoundationModels(reader.id)).toEqual([]);

    // Reader2 downloads another model later; a second migration run must not hand it to Local.
    addStoredFoundationModel(reader.id, 'org_new@main');
    listing.mockResolvedValue(['org_enc@main#fp32', 'org_vlm@main#q4', 'org_new@main']);
    expect(await migrateFoundationCache(listing)).toBe(0);
    expect(storedFoundationModels(DEFAULT_PROFILE_ID)).toEqual(['org_enc@main#fp32', 'org_vlm@main#q4']);
  });

  it('tries the foundation migration again when the browser storage could not be listed', async () => {
    expect(await migrateFoundationCache(async () => null)).toBe(0);
    expect(await migrateFoundationCache(async () => ['org_enc@main'])).toBe(1);
  });

  it('runs both steps from one entry point; recent files move before it returns its promise', async () => {
    ls.setItem('tamias.recentFiles.v1', JSON.stringify([file('a.nii', '2026-01-01T00:00:00Z')]));
    const done = migrateSharedProfileData({ listFoundationCache: async () => ['k'] });
    expect(loadRecentFiles(DEFAULT_PROFILE_ID)).toHaveLength(1);
    await done;
    expect(storedFoundationModels(DEFAULT_PROFILE_ID)).toEqual(['k']);
  });
});

describe('isolation between profiles', () => {
  it('keeps recent files apart and shows the active profile\'s list after a switch', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    const off = startProfileSwitchReset();

    useAppStore.getState().addRecentFile(file('local-ct.nii.gz', '2026-01-01T00:00:00Z'));
    expect(useAppStore.getState().recentFiles.map((f) => f.name)).toEqual(['local-ct.nii.gz']);

    useBenchmarkStore.getState().setCurrentProfile(reader.id);
    expect(useAppStore.getState().recentFiles).toEqual([]);
    useAppStore.getState().addRecentFile(file('reader.dcm', '2026-01-02T00:00:00Z'));
    useAppStore.getState().setModel({
      source: { name: 'seg.onnx', bytes: new Uint8Array(3) },
      bytes: new Uint8Array(3),
      hash: 'h',
      manifest: { name: 'seg' },
    } as never);
    expect(useAppStore.getState().recentFiles.map((f) => f.name)).toEqual(['seg.onnx', 'reader.dcm']);

    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    expect(useAppStore.getState().recentFiles.map((f) => f.name)).toEqual(['local-ct.nii.gz']);
    expect(loadRecentFiles(reader.id).map((f) => f.name)).toEqual(['seg.onnx', 'reader.dcm']);

    // Signed out: nothing is shown and nothing is written for anyone.
    useBenchmarkStore.getState().setCurrentProfile(null);
    expect(useAppStore.getState().recentFiles).toEqual([]);
    useAppStore.getState().addRecentFile(file('anon.nii', '2026-01-03T00:00:00Z'));
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['local-ct.nii.gz']);
    expect(loadRecentFiles(reader.id)).toHaveLength(2);
    off();
  });

  it('keeps foundation settings, stored copies and embeddings apart and unloads loaded models on a switch', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', 'pass', ls);
    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    const off = startProfileSwitchReset();
    const fs = () => useFoundationStore.getState();

    fs().add(foundationModel('enc-a', 'sha-a'));
    fs().setSettings({ runModel: 'sha-a', device: 'wasm', benchmark: { mode: 'vqa', models: ['sha-a'], k: 7, folds: 3 } });
    const embedding = { model: 'enc-a 1.0', ids: ['x'], names: ['x.png'], n: 1, d: 2, data: new Float32Array([1, 0]), msPerImage: 3 };
    fs().setEmbedding(embedding);
    addStoredFoundationModel(DEFAULT_PROFILE_ID, 'org_enc@main');

    useBenchmarkStore.getState().setCurrentProfile(reader.id);
    expect(fake.unloaded).toEqual(['enc-a']);
    expect(fs().models).toEqual([]);
    expect(fs().embedding).toBeNull();
    expect(fs().settings).toEqual(loadFoundationSettings(null));
    expect(storedFoundationModels(reader.id)).toEqual([]);
    fs().setSettings({ device: 'webgpu' });

    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    expect(fs().settings).toMatchObject({ runModel: 'sha-a', device: 'wasm', benchmark: { mode: 'vqa', models: ['sha-a'], k: 7, folds: 3 } });
    expect(fs().embedding).toEqual(embedding);
    expect(loadFoundationSettings(reader.id).device).toBe('webgpu');
    off();
  });

  it('keeps shared foundation bytes while another profile still lists them', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    addStoredFoundationModel(DEFAULT_PROFILE_ID, 'k');
    addStoredFoundationModel(reader.id, 'k');
    addStoredFoundationModel(reader.id, 'k');
    expect(storedFoundationModels(reader.id)).toEqual(['k']);
    expect(removeStoredFoundationModel(reader.id, 'k')).toEqual({ usedElsewhere: true });
    expect(removeStoredFoundationModel(DEFAULT_PROFILE_ID, 'k')).toEqual({ usedElsewhere: false });
  });

  it('a download belongs to the profile that started it, and is not loaded after a switch', async () => {
    let active: string | null = 'p-a';
    let finish!: (files: string) => void;
    const loaded: string[] = [];
    const done = downloadForProfile({
      activeProfile: () => active,
      cacheKey: 'org_enc@main',
      download: () => new Promise<string>((resolve) => (finish = resolve)),
      load: async (files) => void loaded.push(`${active}:${files}`),
    });
    active = 'p-b';
    finish('weights');
    await expect(done).rejects.toThrow(/profile changed/);
    expect(storedFoundationModels('p-a')).toEqual(['org_enc@main']);
    expect(storedFoundationModels('p-b')).toEqual([]);
    expect(loaded).toEqual([]);

    // Without a switch the model is stored and loaded for the same profile.
    await downloadForProfile({
      activeProfile: () => active,
      cacheKey: 'org_vlm@main',
      download: async () => 'vlm',
      load: async (files) => void loaded.push(`${active}:${files}`),
    });
    expect(storedFoundationModels('p-b')).toEqual(['org_vlm@main']);
    expect(loaded).toEqual(['p-b:vlm']);
  });

  it('reads corrupt or foreign settings as the defaults', () => {
    ls.setItem(profileScope('p1').key('tamias.foundation.settings.v1'), '{"device":"gpu","benchmark":{"k":-3,"mode":"x"}}');
    expect(loadFoundationSettings('p1')).toEqual(loadFoundationSettings(null));
    ls.setItem(profileScope('p1').key('tamias.foundation.settings.v1'), 'not json');
    expect(loadFoundationSettings('p1')).toEqual(loadFoundationSettings(null));
  });
});

describe('deleting a profile', () => {
  it('removes its recent files, foundation state, lists and saved data, and nothing of the others', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    const data = memoryKV();
    saveRecentFiles(reader.id, [file('r.nii', '2026-01-01T00:00:00Z')]);
    saveRecentFiles(DEFAULT_PROFILE_ID, [file('l.nii', '2026-01-01T00:00:00Z')]);
    saveFoundationSettings(reader.id, { ...loadFoundationSettings(null), device: 'wasm' });
    addStoredFoundationModel(reader.id, 'only-reader');
    addStoredFoundationModel(reader.id, 'shared');
    addStoredFoundationModel(DEFAULT_PROFILE_ID, 'shared');
    addProfileModel(reader.id, 'seg-reader', ls);
    addProfileModel(reader.id, 'seg-shared', ls);
    addProfileModel(DEFAULT_PROFILE_ID, 'seg-shared', ls);
    const nc = recommendedFoundationModels().find((r) => r.manifest.license.nonCommercial)!.manifest;
    setLicenseAck(reader.id, nc, true);
    setLicenseAck(DEFAULT_PROFILE_ID, nc, true);
    await saveOpenStudy(reader.id, { origin: 'local', name: 'r.nii', openedAt: 'now' }, data);
    await saveOpenStudy(DEFAULT_PROFILE_ID, { origin: 'local', name: 'l.nii', openedAt: 'now' }, data);
    // The Leaderboard's chosen files (tamias.leaderboard-files.v1).
    const files = { chosen: ['import:aaaa1111'], seen: ['import:aaaa1111', 'import:bbbb2222'] };
    writeFileChoice(reader.id, files, ls);
    writeFileChoice(DEFAULT_PROFILE_ID, files, ls);
    expect([...ls.map.keys()].some((k) => k.includes(reader.id) && k.includes('tamias.leaderboard-files.v1'))).toBe(true);
    useFoundationStore.getState().showProfile(reader.id);
    useFoundationStore.getState().setEmbedding({ model: 'm', ids: [], names: [], n: 0, d: 0, data: new Float32Array(0), msPerImage: 0 });
    useFoundationStore.getState().showProfile(DEFAULT_PROFILE_ID);

    const removedFoundation: string[] = [];
    const removedModels: string[] = [];
    const clearedRecords: string[] = [];
    await deleteProfileAndData(reader.id, {
      data,
      listCachedModels: async () => [{ hash: 'seg-reader' }, { hash: 'seg-shared' }],
      deleteModelBytes: async (h) => void removedModels.push(h),
      deleteFoundationCopy: async (k) => void removedFoundation.push(k),
      clearRecords: async (id) => void clearedRecords.push(id),
    });

    expect(listProfiles(ls).map((p) => p.id)).toEqual([DEFAULT_PROFILE_ID]);
    expect([...ls.map.keys()].filter((k) => k.includes(reader.id))).toEqual([]);
    expect(loadRecentFiles(reader.id)).toEqual([]);
    expect(loadFoundationSettings(reader.id)).toEqual(loadFoundationSettings(null));
    expect(storedFoundationModels(reader.id)).toEqual([]);
    expect(listLicenseAcks(reader.id)).toEqual([]);
    expect(listLicenseAcks(DEFAULT_PROFILE_ID)).toHaveLength(1);
    expect(await loadOpenStudy(reader.id, data)).toBeNull();
    expect(readFileChoice(reader.id, ls)).toBeNull();
    expect(removedFoundation).toEqual(['only-reader']);
    expect(removedModels).toEqual(['seg-reader']);
    expect(clearedRecords).toEqual([reader.id]);
    // Embeddings kept in memory for the deleted profile are gone too.
    useFoundationStore.getState().showProfile(reader.id);
    expect(useFoundationStore.getState().embedding).toBeNull();
    useFoundationStore.getState().showProfile(DEFAULT_PROFILE_ID);

    // The Local profile keeps everything.
    expect(loadRecentFiles(DEFAULT_PROFILE_ID).map((f) => f.name)).toEqual(['l.nii']);
    expect(storedFoundationModels(DEFAULT_PROFILE_ID)).toEqual(['shared']);
    expect((await loadOpenStudy(DEFAULT_PROFILE_ID, data))?.name).toBe('l.nii');
    expect(readFileChoice(DEFAULT_PROFILE_ID, ls)).toEqual(files);
  });

  it('deleting Local also removes the models cached before profiles had their own lists', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    addProfileModel(reader.id, 'reader-model', ls);
    const removed: string[] = [];
    await deleteProfileAndData(DEFAULT_PROFILE_ID, {
      data: memoryKV(),
      listCachedModels: async () => [{ hash: 'legacy' }, { hash: 'reader-model' }],
      deleteModelBytes: async (h) => void removed.push(h),
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(removed).toEqual(['legacy']);
  });

  it('keeps a model cached before per-profile lists for Local when another profile that loaded it is deleted', async () => {
    ensureLocalDefaultProfile(ls);
    const reader = await createProfile('Reader2', undefined, ls);
    const cached = [{ hash: 'legacy' }];
    // Start-up: the model nobody lists becomes Local's (once).
    expect(await migrateModelCache(async () => cached)).toBe(1);
    expect(await migrateModelCache(async () => [...cached, { hash: 'later' }])).toBe(0);
    // Reader2 picks the same file: same hash, same bytes. Local still sees it.
    addProfileModel(reader.id, 'legacy', ls);
    expect(visibleCachedModels(cached, DEFAULT_PROFILE_ID, ls).map((m) => m.hash)).toEqual(['legacy']);

    const removed: string[] = [];
    await deleteProfileAndData(reader.id, {
      data: memoryKV(),
      listCachedModels: async () => cached,
      deleteModelBytes: async (h) => void removed.push(h),
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(removed).toEqual([]);
    expect(visibleCachedModels(cached, DEFAULT_PROFILE_ID, ls).map((m) => m.hash)).toEqual(['legacy']);
  });

  it('removes every saved-data key in the profile\'s namespace, also keys no list names', async () => {
    const data = memoryKV();
    const audit = profileScope('p1').key('tamias.data.monitorAudit.v1');
    const later = profileScope('p1').key('tamias.data.somethingAddedLater.v3');
    const otherAudit = profileScope('p2').key('tamias.data.monitorAudit.v1');
    await data.set(audit, [{ at: 'now', action: 'import' }]);
    await data.set(later, { x: 1 });
    await data.set(otherAudit, [{ at: 'now', action: 'import' }]);
    await saveOpenStudy('p1', { origin: 'local', name: 'a.nii', openedAt: 'now' }, data);

    await clearProfileData('p1', data);
    expect(data.keys()).toEqual([otherAudit]);
  });
});

describe('without persistent storage', () => {
  it('keeps recent files and settings per profile in memory when localStorage refuses writes', async () => {
    setStorageEnv({ localStorage: fakeLocalStorage({ refuseWrites: true }) });
    saveRecentFiles('p1', [file('a.nii', '2026-01-01T00:00:00Z')]);
    saveFoundationSettings('p1', { ...loadFoundationSettings(null), device: 'wasm' });
    expect(loadRecentFiles('p1').map((f) => f.name)).toEqual(['a.nii']);
    expect(loadRecentFiles('p2')).toEqual([]);
    expect(loadFoundationSettings('p1').device).toBe('wasm');
    expect(sessionKV().keys()).toContain(profileScope('p1').key('tamias.recentFiles.v1'));
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('works with no localStorage at all, and a new session starts empty', () => {
    setStorageEnv({});
    saveRecentFiles('p1', [file('a.nii', '2026-01-01T00:00:00Z')]);
    expect(loadRecentFiles('p1')).toHaveLength(1);
    setStorageEnv({});
    expect(loadRecentFiles('p1')).toEqual([]);
  });
});
