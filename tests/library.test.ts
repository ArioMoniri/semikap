/**
 * Library › Models (UX spec §3.5, PR 13): one list of task models (Radiology
 * and Pathology) and foundation models, its kind filter and search, Review's
 * Run picker (recent models first), the cached-model migration that keeps a
 * user's old "Cached models", and what the remove confirmation names.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  filterLibrary,
  forgetModelUse,
  kindCounts,
  libraryModels,
  markModelUsed,
  migrateCachedModels,
  modelIO,
  modelUsage,
  modelsForViewer,
  pickerModels,
  recentModelKeys,
  shownKinds,
  storedWhere,
  tryLabel,
  unlistedCachedModels,
  usageSentence,
  type LibraryModel,
} from '../src/lib/registry/library';
import { listRegistry, registerModel } from '../src/lib/registry/registry';
import { listFoundationRegistry, registerFoundationModel } from '../src/lib/registry/catalog';
import { listPathologyRegistry, registerPathologyModel } from '../src/lib/registry/pathology-models';
import { validateOnnx } from '../src/lib/registry/onnx-validate';
import { addProfileModel } from '../src/lib/state/model-cache-index';
import { parseManifest } from '../src/lib/inference/manifest';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { kindsSub, parseKinds } from '../src/lib/ui/library-route';
import { DEFAULT_PROFILE_ID, type KVStore } from '../src/lib/workspace/profiles';

function memStore(): KVStore & { dump(): Record<string, string> } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  } as KVStore & { dump(): Record<string, string> };
}

const read = (p: string) => new Uint8Array(readFileSync(p));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

const thresholdBytes = read('examples/threshold_seg.onnx');
const thresholdHash = sha(thresholdBytes);
const thresholdManifest = parseManifest(json('examples/threshold_seg.json'));
const tissueBytes = read('examples/pathology/tissue_mask.onnx');
const tissueManifest = parsePathologyManifest(json('examples/pathology/tissue_mask.json'));
const toyManifest = parseFoundationManifest(json('examples/foundation/toy_encoder.json'));
const toyBytes = read('examples/foundation/toy_encoder.onnx');

const P = 'p1';

/** A profile with one model of each family. */
function seeded() {
  const store = memStore();
  registerModel(P, { hash: thresholdHash, manifest: thresholdManifest, validation: validateOnnx(thresholdBytes), addedAt: '2026-01-01T00:00:00Z' }, store);
  registerPathologyModel(P, { hash: sha(tissueBytes), manifest: tissueManifest, validation: validateOnnx(tissueBytes) }, store);
  registerFoundationModel(P, { hash: sha(toyBytes), manifest: { ...toyManifest, name: 'Toy encoder A (toy demo)' } }, store);
  const models = libraryModels({
    registry: listRegistry(P, store),
    pathology: listPathologyRegistry(P, store),
    foundation: listFoundationRegistry(P, store),
  });
  return { store, models };
}

describe('the merged list', () => {
  it('lists task and foundation models together, newest first, each once', () => {
    const { models } = seeded();
    expect(models).toHaveLength(3);
    // The threshold model is dated 2026-01-01; the other two were added now.
    expect(models.at(-1)!.name).toBe(thresholdManifest.name);
    const kinds = Object.fromEntries(models.map((m) => [`${m.viewer}:${m.family}`, m.kind]));
    expect(kinds).toEqual({ 'radiology:task': 'segmentation', 'pathology:task': 'segmentation', 'radiology:foundation': 'encoder' });
    // An entry listed twice is shown once.
    const entry = models.at(-1)!.entry!;
    expect(libraryModels({ registry: [entry, entry] })).toHaveLength(1);
  });

  it('says what each model is, its check and whether it is the toy demo', () => {
    const { models } = seeded();
    const byFamily = (f: string, v: string) => models.find((m) => m.family === f && m.viewer === v)!;
    const threshold = byFamily('task', 'radiology');
    expect(threshold.what).toMatch(/^Segmentation/);
    expect(threshold.check).not.toBe('not-checked');
    const toy = byFamily('foundation', 'radiology');
    expect(toy.what).toBe('Image encoder');
    expect(toy.toyDemo).toBe(true);
    expect(toy.check).toBe('not-checked');
    expect(byFamily('task', 'pathology').what).toBe('Patch segmentation');
  });

  it('says what a model takes and gives', () => {
    const { models } = seeded();
    for (const m of models) {
      const io = modelIO(m)!;
      expect(io.inputs).not.toBe('');
      expect(io.outputs).not.toBe('');
    }
    const toy = models.find((m) => m.family === 'foundation')!;
    expect(modelIO(toy)!.outputs).toMatch(/embedding/);
  });
});

describe('kind filter and search', () => {
  it('counts each kind and shows chips only for kinds that have models', () => {
    const { models } = seeded();
    expect(kindCounts(models)).toEqual({ segmentation: 2, classification: 0, detection: 0, encoder: 1, vlm: 0 });
    expect(shownKinds(models)).toEqual(['segmentation', 'encoder']);
  });

  it('filters by any of the chosen kinds and by search text', () => {
    const { models } = seeded();
    expect(filterLibrary(models, [], '')).toHaveLength(3);
    expect(filterLibrary(models, ['encoder'], '').map((m) => m.family)).toEqual(['foundation']);
    expect(filterLibrary(models, ['encoder', 'segmentation'], '')).toHaveLength(3);
    expect(filterLibrary(models, ['vlm'], '')).toEqual([]);
    expect(filterLibrary(models, [], 'TOY DEMO').map((m) => m.family)).toEqual(['foundation']);
    expect(filterLibrary(models, [], 'patch').map((m) => m.viewer)).toEqual(['pathology']);
    expect(filterLibrary(models, ['encoder'], 'patch')).toEqual([]);
  });

  it('keeps the filter in the address, with foundation as a short name', () => {
    expect(parseKinds('kind=foundation')).toEqual(['encoder', 'vlm']);
    expect(parseKinds('kind=encoders,vision-language')).toEqual(['encoder', 'vlm']);
    expect(parseKinds('kind=segmentation,nope')).toEqual(['segmentation']);
    expect(parseKinds('')).toEqual([]);
    expect(kindsSub(['vlm', 'encoder'])).toBe('kind=foundation');
    expect(kindsSub(['segmentation'])).toBe('kind=segmentation');
    expect(kindsSub([])).toBe('');
    expect(kindsSub(['segmentation', 'classification', 'detection', 'encoder', 'vlm'])).toBe('');
  });
});

describe("Review's Run picker", () => {
  it('lists the models each viewer runs: Radiology its task and foundation models, Pathology its patch models', () => {
    const { models } = seeded();
    expect(modelsForViewer(models, 'radiology').map((m) => m.family).sort()).toEqual(['foundation', 'task']);
    expect(modelsForViewer(models, 'pathology').map((m) => m.viewer)).toEqual(['pathology']);
  });

  it('puts the recently used models first, up to five, and searches all', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, name: `Model ${i}`, addedAt: `2026-01-0${i + 1}` }) as LibraryModel);
    const mk = (r: LibraryModel) => ({ ...r, version: '1', what: 'Segmentation', kind: 'segmentation', license: '', hfRepo: undefined, entry: undefined }) as LibraryModel;
    const all = rows.map(mk);
    expect(pickerModels(all, { recent: [], query: '' }).map((m) => m.key)).toEqual(['k7', 'k6', 'k5', 'k4', 'k3']);
    expect(pickerModels(all, { recent: ['k1', 'k0'], query: '' }).map((m) => m.key)).toEqual(['k1', 'k0', 'k7', 'k6', 'k5']);
    expect(pickerModels(all, { recent: ['k1'], query: 'model 2' }).map((m) => m.key)).toEqual(['k2']);
  });

  it('remembers the models a profile used, most recent first, per profile', () => {
    const store = memStore();
    markModelUsed(P, 'a', store);
    markModelUsed(P, 'b', store);
    markModelUsed(P, 'a', store);
    markModelUsed('other', 'c', store);
    expect(recentModelKeys(P, store)).toEqual(['a', 'b']);
    expect(recentModelKeys('other', store)).toEqual(['c']);
    forgetModelUse(P, 'a', store);
    expect(recentModelKeys(P, store)).toEqual(['b']);
  });
});

describe('Details', () => {
  it('names the action by what is open', () => {
    const task = { viewer: 'radiology', toyDemo: false } as const;
    expect(tryLabel(task, { series: true, slide: false })).toBe('Try on the open series');
    expect(tryLabel(task, { series: false, slide: false })).toBe('Try in Review');
    expect(tryLabel({ viewer: 'radiology', toyDemo: true }, { series: false, slide: false })).toBe('Try on the example images');
    expect(tryLabel({ viewer: 'pathology', toyDemo: false }, { series: true, slide: true })).toBe('Try on the open slide');
  });

  it('says where a model is kept', () => {
    expect(storedWhere({ family: 'foundation', toyDemo: true }, { inBrowser: false })).toBe('Comes with the app');
    expect(storedWhere({ family: 'task', toyDemo: false }, { inBrowser: true })).toBe('Browser storage on this device');
    expect(storedWhere({ family: 'foundation', toyDemo: false }, { inBrowser: false, loaded: true })).toMatch(/In memory/);
    expect(storedWhere({ family: 'task', toyDemo: false }, { inBrowser: false })).toMatch(/Not on this device/);
  });
});

describe('remove: what uses the model', () => {
  const comparisons = [
    { name: 'Liver vs threshold', models: [{ id: 'Threshold@1.0.0', name: 'Threshold' }, { id: 'other@2', name: 'Other' }] },
    { name: 'Trace run', models: [{ id: 'threshold', name: 'threshold' }, { id: 'x', name: 'x' }] },
    { name: 'Unrelated', models: [{ id: 'a@1', name: 'A' }, { id: 'b@1', name: 'B' }] },
    { name: 'Imported', models: [{ id: 'Threshold@imported', name: 'Threshold' }, { id: 'b@1', name: 'B' }] },
    { name: 'Similar name', models: [{ id: 'Threshold v2@1.0.0', name: 'Threshold v2' }, { id: 'b@1', name: 'B' }] },
  ];

  it('finds comparisons by model name (any version) or trace id, and monitored models by name', () => {
    const u = modelUsage({ name: 'Threshold', version: '1.0.0' }, comparisons, ['threshold', 'Threshold', 'Liver AI']);
    expect(u.comparisons).toEqual(['Liver vs threshold', 'Trace run', 'Imported']);
    expect(u.monitored).toEqual(['threshold', 'Threshold']);
    expect(usageSentence(u)).toMatch(/^Used by 3 comparisons “Liver vs threshold”, “Trace run” and 1 more and monitored model/);
    expect(usageSentence(u)).toMatch(/They keep their results\.$/);
  });

  it('says so when nothing uses it, and shortens long lists', () => {
    expect(usageSentence({ comparisons: [], monitored: [] })).toBe('No comparison or monitored model uses it.');
    expect(usageSentence({ comparisons: ['a', 'b', 'c', 'd'], monitored: [] })).toBe('Used by 4 comparisons “a”, “b” and 2 more. They keep their results.');
    expect(usageSentence({ comparisons: ['a'], monitored: [] }).length).toBeLessThanOrEqual(120);
  });
});

describe('cached models (the old Model picker list) are kept', () => {
  const cachedThreshold = { hash: thresholdHash, name: thresholdManifest.name, cachedAt: '2025-06-01T10:00:00Z', manifest: thresholdManifest };

  it('adds the profile’s cached models to its registry on read, checked like a new model', async () => {
    const store = memStore();
    addProfileModel(P, thresholdHash, store);
    expect(unlistedCachedModels(P, [cachedThreshold], store)).toHaveLength(1);
    const added = await migrateCachedModels(P, [cachedThreshold], async () => thresholdBytes, store);
    expect(added).toBe(1);
    const [entry] = listRegistry(P, store);
    expect(entry).toMatchObject({ hash: thresholdHash, name: thresholdManifest.name, source: 'viewer', addedAt: '2025-06-01T10:00:00Z' });
    expect(entry!.validation.ok).toBe(true);
    // Read again: nothing to do, nothing rewritten.
    const before = JSON.stringify(store.dump());
    expect(await migrateCachedModels(P, [cachedThreshold], async () => thresholdBytes, store)).toBe(0);
    expect(JSON.stringify(store.dump())).toBe(before);
  });

  it('never touches a model another profile holds, and never removes anything', async () => {
    const store = memStore();
    addProfileModel('someone-else', thresholdHash, store);
    expect(await migrateCachedModels(P, [cachedThreshold], async () => thresholdBytes, store)).toBe(0);
    expect(listRegistry(P, store)).toEqual([]);
    expect(listRegistry('someone-else', store)).toEqual([]);
  });

  it('the default profile also gets cached models from before profiles kept their own list', async () => {
    const store = memStore();
    expect(await migrateCachedModels(DEFAULT_PROFILE_ID, [cachedThreshold], async () => thresholdBytes, store)).toBe(1);
    expect(listRegistry(DEFAULT_PROFILE_ID, store).map((e) => e.hash)).toEqual([thresholdHash]);
  });

  it('keeps an existing entry as it is, and leaves an unreadable file for a later try', async () => {
    const store = memStore();
    addProfileModel(P, thresholdHash, store);
    registerModel(P, { hash: thresholdHash, manifest: thresholdManifest, validation: validateOnnx(thresholdBytes), intendedUse: 'Demo' }, store);
    const before = JSON.stringify(listRegistry(P, store));
    expect(await migrateCachedModels(P, [cachedThreshold], async () => thresholdBytes, store)).toBe(0);
    expect(JSON.stringify(listRegistry(P, store))).toBe(before);

    const fresh = memStore();
    addProfileModel(P, thresholdHash, fresh);
    expect(await migrateCachedModels(P, [cachedThreshold], async () => null, fresh)).toBe(0);
    expect(await migrateCachedModels(P, [cachedThreshold], async () => { throw new Error('gone'); }, fresh)).toBe(0);
    expect(unlistedCachedModels(P, [cachedThreshold], fresh)).toHaveLength(1);
  });
});
