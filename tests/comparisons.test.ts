/**
 * Saved comparisons (UX spec §3.3): created, listed, renamed and deleted per
 * profile; the list follows the active profile; the list row's verdict comes
 * from the same paired comparison the Leaderboard computes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  cleanName,
  comparisonProblem,
  comparisonsUsingDataset,
  createComparison,
  deleteComparison,
  freezeComparison,
  getComparison,
  isComparison,
  listComparisons,
  renameComparison,
  summarize,
  unfreezeComparison,
  type NewComparison,
} from '../src/lib/benchmark/comparisons';
import { clearProfileData, memoryKV } from '../src/lib/state/profile-data';
import { profileScope } from '../src/lib/workspace/profiles';
import { useBenchmarkStore } from '../src/lib/state/benchmarkStore';
import { followActiveProfile, setComparisonStorage, useComparisonStore } from '../src/lib/state/comparisonStore';
import { pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { comparisonCommands } from '../src/lib/ui/commands';

const input = (over: Partial<NewComparison> = {}): NewComparison => ({
  name: 'nnUNet-3d vs UNet-baseline',
  type: 'segmentation',
  source: 'import',
  models: [
    { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
    { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
  ],
  cases: 24,
  dataset: 'segmentation-results.csv',
  results: { store: 'benchmark-records', recordIds: ['a', 'b'] },
  ...over,
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('comparison store', () => {
  it('creates, lists (newest first), renames and deletes', async () => {
    const kv = memoryKV();
    const a = await createComparison('p1', input({ name: 'First' }), { store: kv, now: '2026-01-01T00:00:00Z', id: 'cmp-aaaaaaaaaaaaaaaa' });
    const b = await createComparison('p1', input({ name: 'Second' }), { store: kv, now: '2026-01-02T00:00:00Z', id: 'cmp-bbbbbbbbbbbbbbbb' });
    expect(a.schema).toBe('tamias.comparison.v1');
    expect(a.createdAt).toBe('2026-01-01T00:00:00Z');
    expect((await listComparisons('p1', kv)).map((c) => c.name)).toEqual(['Second', 'First']);

    const renamed = await renameComparison('p1', a.id, '  Liver   models  ', { store: kv, now: '2026-01-03T00:00:00Z' });
    expect(renamed?.name).toBe('Liver models');
    expect(renamed?.createdAt).toBe('2026-01-01T00:00:00Z');
    expect(renamed?.updatedAt).toBe('2026-01-03T00:00:00Z');
    // A rename is a change: it moves to the top.
    expect((await listComparisons('p1', kv)).map((c) => c.id)).toEqual([a.id, b.id]);
    expect(await renameComparison('p1', 'cmp-cccccccccccccccc', 'x', { store: kv })).toBeNull();
    await expect(renameComparison('p1', a.id, '   ', { store: kv })).rejects.toThrow(/name/);

    await deleteComparison('p1', a.id, kv);
    expect((await listComparisons('p1', kv)).map((c) => c.id)).toEqual([b.id]);
    expect(await getComparison('p1', a.id, kv)).toBeNull();
    await deleteComparison('p1', b.id, kv);
    // The last one gone leaves no empty key behind.
    expect(kv.size).toBe(0);
  });

  it('keeps the mark of the example comparison from real images through a rename (#155)', async () => {
    const kv = memoryKV();
    const c = await createComparison('p1', input({ source: 'images', example: 'chest-ct' }), { store: kv, id: 'cmp-eeeeeeeeeeeeeeee' });
    expect(c.example).toBe('chest-ct');
    await renameComparison('p1', c.id, 'Renamed', { store: kv });
    expect((await getComparison('p1', c.id, kv))?.example).toBe('chest-ct');
    // Only that value: anything else is not a comparison this version wrote.
    expect(isComparison({ ...c, example: 'other' })).toBe(false);
    expect(isComparison({ ...c, example: undefined })).toBe(true);
  });

  it('two changes at once both land (one read-and-write each)', async () => {
    const kv = memoryKV();
    const a = await createComparison('p1', input({ name: 'A' }), { store: kv, id: 'cmp-aaaaaaaaaaaaaaaa' });
    await Promise.all([
      createComparison('p1', input({ name: 'B' }), { store: kv, id: 'cmp-bbbbbbbbbbbbbbbb' }),
      renameComparison('p1', a.id, 'A renamed', { store: kv }),
      createComparison('p1', input({ name: 'C' }), { store: kv, id: 'cmp-cccccccccccccccc' }),
    ]);
    expect((await listComparisons('p1', kv)).map((c) => c.name).sort()).toEqual(['A renamed', 'B', 'C']);
    await deleteComparison('p1', ['cmp-bbbbbbbbbbbbbbbb', 'cmp-cccccccccccccccc'], kv);
    expect((await listComparisons('p1', kv)).map((c) => c.name)).toEqual(['A renamed']);
  });

  it('keeps each profile to itself, and a deleted profile takes its comparisons with it', async () => {
    const kv = memoryKV();
    await createComparison('p1', input(), { store: kv });
    await createComparison('p2', input({ name: 'Theirs' }), { store: kv });
    expect((await listComparisons('p1', kv)).map((c) => c.name)).toEqual(['nnUNet-3d vs UNet-baseline']);
    expect(kv.keys().every((k) => k.endsWith(profileScope('p1').key('')) || k.endsWith(profileScope('p2').key('')))).toBe(true);
    await clearProfileData('p1', kv);
    expect(await listComparisons('p1', kv)).toEqual([]);
    expect(await listComparisons('p2', kv)).toHaveLength(1);
  });

  it('refuses a comparison without a name, two models or results', async () => {
    expect(comparisonProblem(input({ name: '  ' }))).toMatch(/name/);
    expect(comparisonProblem(input({ models: [{ id: 'a', name: 'a' }, { id: 'a', name: 'a' }] }))).toMatch(/two or more/);
    expect(comparisonProblem(input({ results: { store: 'benchmark-records', recordIds: [] } }))).toMatch(/no results/);
    await expect(createComparison('p1', input({ name: '' }), { store: memoryKV() })).rejects.toThrow();
    expect(cleanName('x'.repeat(200))).toHaveLength(80);
  });

  it('skips stored values that are not comparisons', async () => {
    const kv = memoryKV();
    const good = await createComparison('p1', input(), { store: kv });
    await kv.set(profileScope('p1').key('tamias.data.comparisons.v1'), [good, { id: 'nope' }, null, { ...good, id: 'bad id' }]);
    expect(await listComparisons('p1', kv)).toEqual([good]);
    expect(isComparison({ ...good, models: [good.models[0]] })).toBe(false);
    expect(isComparison({ ...good, type: 'radiomics' })).toBe(false);
  });

  it('lists each comparison by name in the command palette', async () => {
    const c = await createComparison('p1', input({ name: 'Liver models' }), { store: memoryKV(), now: '2026-01-01T00:00:00Z' });
    const [cmd] = comparisonCommands([summarize(c)], Date.parse('2026-01-01T02:00:00Z'));
    expect(cmd).toMatchObject({
      title: 'Liver models',
      group: 'recent',
      action: { kind: 'go', to: { view: 'evaluate', panel: 'result', sub: c.id } },
    });
    expect(cmd!.description).toMatch(/^Segmentation · nnUNet-3d vs UNet-baseline · /);
  });
});

describe('the comparisons list follows the active profile', () => {
  beforeEach(() => setComparisonStorage(memoryKV()));

  it('a profile switch empties the list at once, then shows the new profile’s', async () => {
    useBenchmarkStore.getState().setCurrentProfile('alice');
    const stop = followActiveProfile();
    await settle();
    await useComparisonStore.getState().create(input({ name: 'Alice’s' }));
    expect(useComparisonStore.getState().list.map((c) => c.name)).toEqual(['Alice’s']);

    useBenchmarkStore.getState().setCurrentProfile('bob');
    // Same tick as the switch: nothing of Alice's is left on screen.
    expect(useComparisonStore.getState().list).toEqual([]);
    expect(useComparisonStore.getState().profileId).toBe('bob');
    await settle();
    expect(useComparisonStore.getState().loaded).toBe(true);
    expect(useComparisonStore.getState().list).toEqual([]);

    useBenchmarkStore.getState().setCurrentProfile('alice');
    await settle();
    expect(useComparisonStore.getState().list.map((c) => c.name)).toEqual(['Alice’s']);
    stop();
  });

  it('a run saves into the profile it started in, not the one open when it ends', async () => {
    const kv = memoryKV();
    setComparisonStorage(kv);
    useBenchmarkStore.getState().setCurrentProfile('dan');
    const stop = followActiveProfile();
    await settle();
    useBenchmarkStore.getState().setCurrentProfile('erin');
    await settle();
    await useComparisonStore.getState().create(input({ name: 'Dan’s run' }), 'dan');
    expect(useComparisonStore.getState().list).toEqual([]);
    expect((await listComparisons('erin', kv)).length).toBe(0);
    expect((await listComparisons('dan', kv)).map((c) => c.name)).toEqual(['Dan’s run']);
    stop();
  });

  it('renames and removes through the store', async () => {
    useBenchmarkStore.getState().setCurrentProfile('carol');
    const stop = followActiveProfile();
    await settle();
    const c = await useComparisonStore.getState().create(input());
    await useComparisonStore.getState().rename(c.id, 'Renamed');
    expect(useComparisonStore.getState().list[0]!.name).toBe('Renamed');
    await useComparisonStore.getState().remove(c.id);
    expect(useComparisonStore.getState().list).toEqual([]);
    stop();
  });
});

describe('the verdict in a list row', () => {
  it('reads the bundled example pair as a clear difference, as the Leaderboard does', async () => {
    const f = exampleResultsFile('segmentation');
    const records = segRowsToRecords(await parseSegResultsFile(f.name, f.bytes), {
      profileId: 'p1',
      appVersion: 'test',
      datasetName: f.name,
    });
    const answer = pairedAtDefaults(records);
    expect(answer?.verdict.chip).toBe('clear');
    expect(answer?.verdict.sentence).toMatch(/nnUNet-3d/);
    expect(answer?.names).toEqual({ a: 'nnUNet-3d', b: 'UNet-baseline' });
  });

  it('has none for one model or no records', () => {
    expect(pairedAtDefaults([])).toBeNull();
  });
});

describe('a comparison made from a Library dataset', () => {
  const ref = { id: 'ds-1', name: 'Liver set', version: 'a'.repeat(64), fingerprint: 'b'.repeat(64) };

  it('keeps the dataset id, version and fingerprint, and reads them back unchanged', async () => {
    const kv = memoryKV();
    const made = await createComparison('p1', input({ source: 'dataset', dataset: 'Liver set', datasetRef: ref }), { store: kv });
    const back = await getComparison('p1', made.id, kv);
    expect(back?.source).toBe('dataset');
    expect(back?.datasetRef).toEqual(ref);
  });

  it('older comparisons without a dataset still open; a broken dataset reference is not read', async () => {
    const kv = memoryKV();
    const old = await createComparison('p1', input(), { store: kv });
    expect(old.datasetRef).toBeUndefined();
    expect(isComparison(old)).toBe(true);
    expect(isComparison({ ...old, source: 'dataset' })).toBe(false);
    expect(isComparison({ ...old, source: 'dataset', datasetRef: { ...ref, version: 3 } })).toBe(false);
    expect(isComparison({ ...old, source: 'dataset', datasetRef: ref })).toBe(true);
  });

  it('a new comparison from a dataset needs its reference', () => {
    expect(comparisonProblem(input({ source: 'dataset' }))).toMatch(/dataset/);
  });

  it('names the comparisons that use a dataset (any version)', async () => {
    const kv = memoryKV();
    await createComparison('p1', input({ name: 'On the set', source: 'dataset', datasetRef: ref }), { store: kv });
    await createComparison('p1', input({ name: 'Elsewhere' }), { store: kv });
    const list = await listComparisons('p1', kv);
    expect(comparisonsUsingDataset(list, 'ds-1')).toEqual(['On the set']);
    expect(comparisonsUsingDataset(list, 'ds-2')).toEqual([]);
  });
});

describe('freezing a saved comparison (#97)', () => {
  const frozenState = (at: string, settingsSha256 = 's1') => ({
    at,
    definitionId: 'def-1',
    recordIds: ['a', 'b'],
    inputsSha256: 'i1',
    files: [{ key: 'import:aaaa1111', records: 2, sha256: 'f1' }],
    modelHashes: ['UNet-baseline@imported', 'nnUNet-3d@imported'],
    labelLists: [{ labelListId: 'list-1', labelSchemaHash: '0a1b2c3d', name: 'Liver', records: 2 }],
    unstampedRecords: 0,
    labelStampsSha256: 'l1',
    settings: { metric: 'dice', mode: 'all-pairs' as const, baseline: '', adjust: 'holm' as const, alpha: 0.05, margin: 0, excluded: [] },
    settingsSha256,
    countedSha256: 'c1',
    statistics: {
      settings: { metric: 'dice', mode: 'all-pairs' as const, baseline: '', adjust: 'holm' as const, alpha: 0.05, margin: 0, excluded: [] },
      verdict: null,
      measures: [],
    },
    outputsSha256: 'o1',
  });

  it('freezes, keeps the freeze through a reload, refuses a second freeze, and unfreezes with history', async () => {
    const kv = memoryKV();
    const c = await createComparison('p1', input(), { store: kv, now: '2026-01-01T00:00:00Z', id: 'cmp-aaaaaaaaaaaaaaaa' });
    expect(c.frozen).toBeUndefined();
    const f = await freezeComparison('p1', c.id, frozenState('2026-01-02T00:00:00Z'), { store: kv });
    expect(f?.frozen?.definitionId).toBe('def-1');
    const read = await getComparison('p1', c.id, kv);
    expect(read?.frozen).toEqual(frozenState('2026-01-02T00:00:00Z'));
    expect(read?.history?.map((e) => e.what)).toEqual(['frozen']);
    await expect(freezeComparison('p1', c.id, frozenState('2026-01-03T00:00:00Z'), { store: kv })).rejects.toThrow(/frozen already/);

    // A tab that still shows an older freeze cannot unfreeze a newer one.
    await expect(unfreezeComparison('p1', c.id, 'def-0', { store: kv, now: '2026-01-04T00:00:00Z' })).rejects.toThrow(/frozen again/);
    expect((await getComparison('p1', c.id, kv))?.frozen?.definitionId).toBe('def-1');
    const u = await unfreezeComparison('p1', c.id, 'def-1', { store: kv, now: '2026-01-04T00:00:00Z' });
    expect(u?.frozen).toBeUndefined();
    expect(u?.history?.map((e) => [e.what, e.at])).toEqual([
      ['frozen', '2026-01-02T00:00:00Z'],
      ['unfrozen', '2026-01-04T00:00:00Z'],
    ]);
    // Frozen again with other settings: the history keeps both.
    await freezeComparison('p1', c.id, frozenState('2026-01-05T00:00:00Z', 's2'), { store: kv });
    expect((await getComparison('p1', c.id, kv))?.history?.map((e) => e.settingsSha256)).toEqual(['s1', 's1', 's2']);
    expect(await unfreezeComparison('p1', 'cmp-bbbbbbbbbbbbbbbb', 'def-1', { store: kv })).toBeNull();
  });

  it('old comparisons (no freeze) parse; a damaged freeze does not', async () => {
    const base = await createComparison('p1', input(), { store: memoryKV(), id: 'cmp-aaaaaaaaaaaaaaaa' });
    expect(isComparison(JSON.parse(JSON.stringify(base)))).toBe(true);
    expect(isComparison({ ...base, frozen: frozenState('2026-01-02T00:00:00Z') })).toBe(true);
    expect(isComparison({ ...base, frozen: { at: 'x' } })).toBe(false);
    expect(isComparison({ ...base, history: [{ what: 'melted' }] })).toBe(false);
  });
});
