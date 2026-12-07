import { describe, expect, it } from 'vitest';
import {
  addProfileModel,
  profileModelHashes,
  removeProfileModel,
  visibleCachedModels,
} from '../src/lib/state/model-cache-index';
import { createProfile, DEFAULT_PROFILE_ID, ensureLocalDefaultProfile, type KVStore } from '../src/lib/workspace/profiles';
import { registerModel } from '../src/lib/registry/registry';
import type { ModelManifest } from '../src/types';

function mem(): KVStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const meta = (hash: string) => ({ hash, name: `m-${hash}` });

describe('per-profile cached-model list', () => {
  it('lists only the models the profile loaded; the bytes stay shared by hash', async () => {
    const store = mem();
    ensureLocalDefaultProfile(store);
    const reader = await createProfile('Reader2', 'secret', store);
    addProfileModel(DEFAULT_PROFILE_ID, 'aaa', store);
    addProfileModel(reader.id, 'bbb', store);
    addProfileModel(reader.id, 'bbb', store);
    expect(profileModelHashes(reader.id, store)).toEqual(['bbb']);
    const all = [meta('aaa'), meta('bbb')];
    expect(visibleCachedModels(all, reader.id, store).map((m) => m.hash)).toEqual(['bbb']);
    expect(visibleCachedModels(all, DEFAULT_PROFILE_ID, store).map((m) => m.hash)).toEqual(['aaa']);
  });

  it('gives models cached before profiles had their own list to the Local profile only', async () => {
    const store = mem();
    ensureLocalDefaultProfile(store);
    const reader = await createProfile('Reader2', undefined, store);
    const all = [meta('legacy'), meta('rr')];
    // Registered (Models → Add) in Reader2: it is Reader2's, not an orphan.
    registerModel(reader.id, { hash: 'rr', manifest: { name: 'rr', version: '1' } as ModelManifest, validation: { ok: true, opsets: [], inputs: [], outputs: [], inputTensors: [], outputTensors: [], opTypes: [], errors: [], warnings: [] } as never }, store);
    expect(visibleCachedModels(all, DEFAULT_PROFILE_ID, store).map((m) => m.hash)).toEqual(['legacy']);
    expect(visibleCachedModels(all, reader.id, store)).toEqual([]);
  });

  it('removing a model from one profile keeps the bytes while another profile still lists it', async () => {
    const store = mem();
    ensureLocalDefaultProfile(store);
    const reader = await createProfile('Reader2', undefined, store);
    addProfileModel(DEFAULT_PROFILE_ID, 'shared', store);
    addProfileModel(reader.id, 'shared', store);
    expect(removeProfileModel(reader.id, 'shared', store)).toEqual({ usedElsewhere: true });
    expect(profileModelHashes(reader.id, store)).toEqual([]);
    expect(removeProfileModel(DEFAULT_PROFILE_ID, 'shared', store)).toEqual({ usedElsewhere: false });
  });
});
