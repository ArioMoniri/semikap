/**
 * New comparison (UX spec §3.3): what each of the four steps needs before
 * Next, which step an address may show, the models offered with their
 * checks, the draft kept across a reload, and the comparison it saves.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_DRAFT,
  TYPE_OPTIONS,
  applyQuery,
  boundRecords,
  casesTable,
  chooseDataset,
  chooseSource,
  chooseType,
  clearDraft,
  comparisonFromDraft,
  datasetsFor,
  draftName,
  firstIncompleteStep,
  modelOptions,
  reachableStep,
  readDraft,
  registryChecks,
  reviewNotes,
  sanitizeDraft,
  setupPreview,
  stepIssues,
  suggestedName,
  toggleModel,
  writeDraft,
  chooseLibraryDataset,
  datasetCoverage,
  libraryChoice,
  datasetResultSets,
  datasetCounted,
  SOURCE_OPTIONS,
  typeOption,
  chooseReads,
  isAvailable,
  type LibraryDatasetChoice,
  type SetupContext,
  type SetupDraft,
} from '../src/lib/benchmark/comparison-setup';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { seriesCaseId } from '../src/lib/datasets/dicom-manifest';
import { resultSetKey } from '../src/lib/benchmark/result-sets';
import { currentVersion, importDatasetManifest } from '../src/lib/datasets/store';
import { memoryKV } from '../src/lib/state/profile-data';
import { readsFromTable, type ReadsTable } from '../src/lib/benchmark/reads';
import type { Table } from '../src/lib/stats/table-import';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import { profileScope } from '../src/lib/workspace/profiles';

async function exampleRecords(): Promise<BenchmarkRecord[]> {
  const f = exampleResultsFile('segmentation');
  return segRowsToRecords(await parseSegResultsFile(f.name, f.bytes), {
    profileId: 'p1',
    appVersion: 'test',
    datasetName: f.name,
    createdAt: '2026-01-01T00:00:00Z',
    importId: 'ex',
  });
}

/** The example's result set: one import of the file (lib/benchmark/result-sets.ts). */
const EXAMPLE_SET = 'import:ex';

const ctx = (over: Partial<SetupContext> = {}): SetupContext => ({
  records: [],
  traces: [],
  registry: [],
  files: { images: 0, masks: 0, paired: 0 },
  ...over,
});

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

/** The example pair, chosen through the steps as a user would. */
async function exampleDraft(): Promise<{ d: SetupDraft; c: SetupContext }> {
  const c = ctx({ records: await exampleRecords() });
  let d = chooseType(EMPTY_DRAFT, 'segmentation');
  d = chooseSource(d, 'import');
  d = chooseDataset(d, EXAMPLE_SET);
  d = toggleModel(d, 'nnUNet-3d@imported', true);
  d = toggleModel(d, 'UNet-baseline@imported', true);
  return { d, c };
}

describe('step 1: what are you comparing?', () => {
  it('offers the comparison types, with Detection not available yet', () => {
    expect(TYPE_OPTIONS.map((t) => t.id)).toEqual([
      'segmentation',
      'classification',
      'agent-workups',
      'foundation',
      'detection',
      'readers',
    ]);
    expect(TYPE_OPTIONS.filter((t) => t.sources.length === 0).map((t) => t.id)).toEqual(['detection']);
    expect(TYPE_OPTIONS.find((t) => t.id === 'readers')?.unavailable).toBeUndefined();
    for (const t of TYPE_OPTIONS) expect(t.description.length).toBeLessThanOrEqual(120);
  });

  it('needs an available type', () => {
    expect(stepIssues('type', EMPTY_DRAFT, ctx())).toEqual(['Choose what you are comparing.']);
    expect(stepIssues('type', { ...EMPTY_DRAFT, type: 'detection' }, ctx())[0]).toMatch(/not available/);
    expect(stepIssues('type', chooseType(EMPTY_DRAFT, 'segmentation'), ctx())).toEqual([]);
  });

  it('a different type starts the later steps again; a type with one source picks it', () => {
    const d = { ...EMPTY_DRAFT, type: 'segmentation' as const, source: 'import' as const, models: ['a', 'b'] };
    expect(chooseType(d, 'segmentation')).toBe(d);
    expect(chooseType(d, 'classification')).toMatchObject({ type: 'classification', source: 'import', models: [] });
    expect(chooseType(d, 'agent-workups').source).toBe('import');
    expect(chooseType(EMPTY_DRAFT, 'segmentation').source).toBeNull();
  });
});

describe('step 2: cases', () => {
  it('imported results: needs a results file, then the one chosen', async () => {
    const d = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'import');
    expect(stepIssues('cases', d, ctx())).toEqual(['Import a results file, or use the example.']);
    const c = ctx({ records: await exampleRecords() });
    expect(stepIssues('cases', d, c)).toEqual(['Choose the results to compare.']);
    expect(datasetsFor('segmentation', c.records)).toEqual([
      {
        key: EXAMPLE_SET,
        name: 'segmentation-results.csv',
        label: expect.stringMatching(/^segmentation-results\.csv · imported \S/),
        kind: 'import',
        cases: 24,
        models: 2,
        tasks: ['segmentation'],
        newest: '2026-01-01T00:00:00Z',
      },
    ]);
    expect(datasetsFor('classification', c.records)).toEqual([]);
    expect(stepIssues('cases', chooseDataset(d, EXAMPLE_SET), c)).toEqual([]);
  });

  it('run on images: needs images and reference masks, chosen again after a reload', () => {
    const d = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'images');
    expect(stepIssues('cases', d, ctx())).toEqual(['Choose the images to run on.']);
    expect(stepIssues('cases', { ...d, images: 1 }, ctx())[0]).toMatch(/again/);
    expect(stepIssues('cases', d, ctx({ files: { images: 3, masks: 0, paired: 0 } }))[0]).toMatch(/reference masks/);
    expect(stepIssues('cases', d, ctx({ files: { images: 3, masks: 3, paired: 3 } }))).toEqual([]);
  });

  it('agent work-ups: needs trace files', () => {
    const d = chooseType(EMPTY_DRAFT, 'agent-workups');
    expect(stepIssues('cases', d, ctx())[0]).toMatch(/trace files/);
    expect(stepIssues('cases', d, ctx({ traces: [{ modelId: 'm', caseId: 'c', file: 'f' }] }))).toEqual([]);
  });

  it('a different source clears the cases and models', () => {
    const d = { ...EMPTY_DRAFT, type: 'segmentation' as const, source: 'import' as const, dataset: 'x', models: ['a'] };
    expect(chooseSource(d, 'images')).toMatchObject({ source: 'images', dataset: null, models: [] });
  });
});

describe('step 3: models', () => {
  it('offers the models in the chosen results, and needs two that share cases', async () => {
    const { d, c } = await exampleDraft();
    expect(modelOptions(d, c).map((o) => [o.id, o.name, o.detail])).toEqual([
      ['UNet-baseline@imported', 'UNet-baseline', '24 cases'],
      ['nnUNet-3d@imported', 'nnUNet-3d', '24 cases'],
    ]);
    expect(stepIssues('models', d, c)).toEqual([]);
    expect(stepIssues('models', toggleModel(d, 'nnUNet-3d@imported', false), c)).toEqual(['Choose two or more models.']);
  });

  it('marks a model with fewer cases than the others', async () => {
    const records = (await exampleRecords()).filter((r) => !(r.model.name === 'UNet-baseline' && r.case.caseId === 'case001'));
    const { d } = await exampleDraft();
    const options = modelOptions(d, ctx({ records }));
    expect(options.find((o) => o.name === 'UNet-baseline')!.checks).toEqual([
      { tone: 'warning', text: 'Has results for 23 of 24 cases.' },
    ]);
  });

  it('checks registry models before a run on images: missing file, wrong input shape, wrong task', () => {
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', cached: false })[0]!.text).toMatch(/missing/);
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', cached: true, inputShape: [1, 3, 224, 224] })).toEqual([
      { tone: 'danger', text: 'Input shape 1 × 3 × 224 × 224 is not a 3D volume.' },
    ]);
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', inputShape: [1, 2, 'D', 'H', 'W'] })[0]!.text).toBe(
      'Expects 2 channels; the cases have 1.'
    );
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', task: 'classification' })[0]!.text).toMatch(/segmentation/);
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', cached: true, modality: 'CT', inputShape: [1, 1, 'D', 'H', 'W'] })).toEqual([
      { tone: 'ok', text: 'Checked: segmentation model for CT.' },
    ]);
    expect(registryChecks({ hash: 'h', name: 'm', version: '1', cached: true, modality: 'Other' })[0]!.text).toBe(
      'Checked: segmentation model.'
    );
  });

  it('a run on images takes exactly two models, none with a problem', () => {
    const registry = [
      { hash: 'a', name: 'A', version: '1', cached: true },
      { hash: 'b', name: 'B', version: '1', cached: true },
      { hash: 'c', name: 'C', version: '1', cached: false },
    ];
    const c = ctx({ registry, files: { images: 2, masks: 2, paired: 2 } });
    let d = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'images');
    d = toggleModel(toggleModel(d, 'a', true), 'c', true);
    expect(stepIssues('models', d, c)[0]).toMatch(/Fix the problems/);
    d = toggleModel(toggleModel(d, 'c', false), 'b', true);
    expect(stepIssues('models', d, c)).toEqual([]);
    expect(stepIssues('models', toggleModel(d, 'c', true), c)[0]).toMatch(/two at a time/);
  });
});

describe('step 4: review and run', () => {
  it('names the comparison after its models until the user types a name', async () => {
    const { d, c } = await exampleDraft();
    // In the order they were chosen.
    expect(draftName(d, c)).toBe('nnUNet-3d vs UNet-baseline');
    expect(draftName({ ...d, name: 'Liver', nameEdited: true }, c)).toBe('Liver');
    expect(stepIssues('review', { ...d, name: ' ', nameEdited: true }, c)).toEqual(['Give the comparison a name.']);
    expect(suggestedName(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('binds the chosen results and saves names and counts only', async () => {
    const { d, c } = await exampleDraft();
    const records = boundRecords(d, c.records);
    expect(records).toHaveLength(48);
    const saved = comparisonFromDraft(d, c, records);
    expect(saved).toMatchObject({
      name: 'nnUNet-3d vs UNet-baseline',
      type: 'segmentation',
      source: 'import',
      cases: 24,
      dataset: 'segmentation-results.csv',
      models: [
        { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
        { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
      ],
    });
    expect(saved.results).toEqual({ store: 'benchmark-records', recordIds: records.map((r) => r.id) });
  });

  it('keeps the order the models were chosen in after a run on images', async () => {
    // A run's records name the models (name@version), not the registry hashes
    // chosen, and come as model A then model B: A stays first even when B
    // sorts first by name.
    const rows = (await exampleRecords()).slice(0, 4);
    const records = rows.map((r, i) => ({ ...r, model: { name: i % 2 ? 'Alpha' : 'Zeta', version: '1' } }));
    const d: SetupDraft = { ...EMPTY_DRAFT, type: 'segmentation', source: 'images', models: ['hash-a', 'hash-b'] };
    expect(comparisonFromDraft(d, ctx(), records).models.map((m) => m.name)).toEqual(['Zeta', 'Alpha']);
  });

  it('says when too few cases are shared for a verdict', async () => {
    const records = (await exampleRecords()).filter((r) => Number(r.case.caseId.slice(4)) <= 6);
    const { d } = await exampleDraft();
    expect(reviewNotes(d, ctx({ records }))).toEqual(['6 shared cases. A verdict needs at least 10.']);
  });

  it('agent work-ups bind their trace files', () => {
    const traces = [
      { modelId: 'agent-a', caseId: 'c1', file: 'f1' },
      { modelId: 'agent-b', caseId: 'c1', file: 'f1' },
      { modelId: 'agent-b', caseId: 'c2', file: 'f2' },
    ];
    let d = chooseType(EMPTY_DRAFT, 'agent-workups');
    d = toggleModel(toggleModel(d, 'agent-a', true), 'agent-b', true);
    const c = ctx({ traces });
    expect(firstIncompleteStep(d, c)).toBe('review');
    expect(comparisonFromDraft(d, c, [])).toMatchObject({
      cases: 2,
      // The keys bind the traces; the label shown is a count, not the file names.
      dataset: '2 trace files',
      results: { store: 'traces', traceFiles: ['f1', 'f2'] },
    });
  });
});

describe('which step an address may show', () => {
  it('never skips a step that still needs something', async () => {
    const { d, c } = await exampleDraft();
    expect(firstIncompleteStep(EMPTY_DRAFT, c)).toBe('type');
    expect(reachableStep('review', EMPTY_DRAFT, c)).toBe('type');
    const typed = chooseType(EMPTY_DRAFT, 'segmentation');
    expect(reachableStep('models', typed, c)).toBe('cases');
    expect(reachableStep('type', d, c)).toBe('type');
    expect(reachableStep('review', d, c)).toBe('review');
    // After a reload the records are read again; until then the step waits at Cases.
    expect(reachableStep('review', d, ctx())).toBe('cases');
  });
});

describe('the draft', () => {
  it('is kept per profile, so a reload keeps it', async () => {
    const s = memStore();
    const { d } = await exampleDraft();
    writeDraft('p1', d, s);
    expect(readDraft('p1', s)).toEqual(d);
    expect(readDraft('p2', s)).toEqual(EMPTY_DRAFT);
    expect(s.keys()).toEqual([profileScope('p1').key('tamias.evaluate.draft.v1')]);
    clearDraft('p1', s);
    expect(readDraft('p1', s)).toEqual(EMPTY_DRAFT);
  });

  it("keeps no file name: a set is kept by its key, and an older draft's name is dropped", async () => {
    const s = memStore();
    const { d } = await exampleDraft();
    writeDraft('p1', d, s);
    expect(s.getItem(s.keys()[0]!)).not.toMatch(/\.csv/);
    for (const dataset of ['import:ex|study.csv', 'study.csv', 'name|study.csv'])
      expect(sanitizeDraft({ type: 'segmentation', source: 'import', dataset }).dataset).toBeNull();
    expect(sanitizeDraft({ type: 'segmentation', source: 'import', dataset: EXAMPLE_SET }).dataset).toBe(EXAMPLE_SET);
  });

  it('drops anything unknown when read back', () => {
    expect(sanitizeDraft({ type: 'radiomics', source: 'import', models: ['a', 'a', 3] })).toEqual(EMPTY_DRAFT);
    expect(sanitizeDraft({ type: 'classification', source: 'images' }).source).toBeNull();
    expect(sanitizeDraft({ type: 'segmentation', source: 'images', models: ['a', 'a', 3] }).models).toEqual(['a']);
    expect(sanitizeDraft('nope')).toEqual(EMPTY_DRAFT);
  });

  it('keeps how many files were picked, never their names', () => {
    const old = sanitizeDraft({ type: 'segmentation', source: 'images', images: ['p1.nii.gz', 'p2.nii.gz'], masks: ['p1.nii.gz'] });
    expect(old).toMatchObject({ images: 2, masks: 1 });
    expect(JSON.stringify(old)).not.toMatch(/p1/);
    expect(sanitizeDraft({ type: 'segmentation', source: 'images', images: 3, masks: -1 })).toMatchObject({ images: 3, masks: 0 });
  });

  it('takes starting choices from the address', () => {
    expect(applyQuery(EMPTY_DRAFT, { source: 'import' })).toMatchObject({ type: 'segmentation', source: 'import' });
    expect(applyQuery(EMPTY_DRAFT, { kind: 'traces' })).toMatchObject({ type: 'agent-workups', source: 'import' });
    expect(applyQuery(EMPTY_DRAFT, { kind: 'classification', source: 'images' })).toMatchObject({
      type: 'classification',
      source: 'import',
    });
  });

  it('previews what the comparison will hold', async () => {
    const { d, c } = await exampleDraft();
    expect(setupPreview(d, c)).toEqual({
      cases: 24,
      casesNote: '24 shared',
      models: ['nnUNet-3d', 'UNet-baseline'],
      dataset: expect.stringMatching(/^segmentation-results\.csv · imported /),
    });
  });

  it('tables the first cases with which chosen model has a result', async () => {
    const { d, c } = await exampleDraft();
    const t = casesTable(d, c, 3);
    expect(t.models).toEqual(['nnUNet-3d', 'UNet-baseline']);
    expect(t.total).toBe(24);
    expect(t.rows).toHaveLength(3);
    expect(t.rows[0]).toEqual({ caseId: 'case001', has: [true, true] });
    // Before two models are chosen, every model in the results is a column.
    expect(casesTable({ ...d, models: [] }, c).models).toEqual(['UNet-baseline', 'nnUNet-3d']);
  });
});

describe('step 2: cases from a Library dataset', () => {
  const SALT = 'c'.repeat(64);
  /** A Library dataset of the example's first `n` cases (ids as a manifest import keeps them: salted pseudonyms). */
  async function exampleSet(n = 24, withRef = n): Promise<{ choice: LibraryDatasetChoice; keys: Map<string, string> }> {
    const ids = Array.from({ length: n }, (_, i) => `case${String(i + 1).padStart(3, '0')}`);
    const keys = new Map<string, string>();
    for (const id of ids) keys.set(id, await pseudonym(SALT, 'case', id));
    return {
      choice: {
        id: 'ds-1',
        name: 'Liver set',
        version: 'a1b2c3d4e5f6',
        fingerprint: 'f0f1f2f3f4f5',
        cases: ids.map((id, i) => ({ caseId: keys.get(id)!, reference: i < withRef })),
      },
      keys,
    };
  }

  async function datasetDraft(n = 24, withRef = n) {
    const { choice, keys } = await exampleSet(n, withRef);
    const records = await exampleRecords();
    const c = ctx({ records, datasets: [choice], caseKeys: keys });
    let d = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset');
    d = chooseLibraryDataset(d, 'ds-1');
    return { d, c, choice };
  }

  it('is a third source for segmentation, with one line that fits', () => {
    expect(typeOption('segmentation').sources).toEqual(['images', 'import', 'dataset']);
    expect(SOURCE_OPTIONS.dataset.title).toBe('Cases from a dataset');
    expect(SOURCE_OPTIONS.dataset.description.length).toBeLessThanOrEqual(120);
    // The older ways stay.
    expect(SOURCE_OPTIONS.images.title).toBe('Run on images');
    expect(SOURCE_OPTIONS.import.title).toBe('Import results');
  });

  it('needs a dataset in Library, then the one chosen, then results on its cases', async () => {
    const d0 = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset');
    expect(stepIssues('cases', d0, ctx())).toEqual(['Add a dataset in Library first.']);
    const { choice, keys } = await exampleSet();
    expect(stepIssues('cases', d0, ctx({ datasets: [choice] }))).toEqual(['Choose a dataset.']);
    const d = chooseLibraryDataset(d0, 'ds-1');
    expect(stepIssues('cases', d, ctx({ datasets: [choice] }))).toEqual([
      'No stored results cover these cases. Import results for them first.',
    ]);
    expect(stepIssues('cases', d, ctx({ datasets: [choice], caseKeys: keys, records: await exampleRecords() }))).toEqual([]);
    // A dataset deleted since is not a choice.
    expect(stepIssues('cases', chooseLibraryDataset(d0, 'ds-gone'), ctx({ datasets: [choice] }))).toEqual(['Choose a dataset.']);
  });

  it('matches results to the dataset by case id, or by the profile’s pseudonym of it', async () => {
    const { d, c } = await datasetDraft(10);
    expect(modelOptions(d, c).map((o) => [o.name, o.cases])).toEqual([
      ['UNet-baseline', 10],
      ['nnUNet-3d', 10],
    ]);
    // A dataset with plain ids (no pseudonyms) matches the same results.
    const plain: LibraryDatasetChoice = {
      ...c.datasets![0]!,
      cases: ['case001', 'case002', 'nope'].map((caseId) => ({ caseId, reference: true })),
    };
    expect(modelOptions(d, ctx({ records: c.records, datasets: [plain] })).map((o) => o.cases)).toEqual([2, 2]);
  });

  it('previews the cases, how many each model covers and how many have a reference', async () => {
    const { d, c } = await datasetDraft(12, 9);
    expect(datasetCoverage(d, c)).toEqual({
      cases: 12,
      withReference: 9,
      models: [
        { id: 'UNet-baseline@imported', name: 'UNet-baseline', cases: 12 },
        { id: 'nnUNet-3d@imported', name: 'nnUNet-3d', cases: 12 },
      ],
    });
    const two = toggleModel(toggleModel(d, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    expect(setupPreview(two, c)).toEqual({
      cases: 12,
      casesNote: '9 with a reference · 12 shared',
      models: ['nnUNet-3d', 'UNet-baseline'],
      dataset: 'Liver set, version a1b2c3',
      leftOut: null,
    });
    // The table lists the dataset's covered cases, by the id the results use.
    const t = casesTable(two, c, 3);
    expect(t.total).toBe(12);
    expect(t.rows[0]).toEqual({ caseId: 'case001', has: [true, true] });
  });

  it('a case in the dataset without results is counted, not listed', async () => {
    const { choice, keys } = await exampleSet(3);
    const extra = { ...choice, cases: [...choice.cases, { caseId: 'case-extra', reference: false }] };
    const c = ctx({ records: await exampleRecords(), datasets: [extra], caseKeys: keys });
    const d = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1');
    const t = casesTable(d, c);
    expect(t.total).toBe(3);
    expect(t.uncovered).toBe(1);
    expect(t.rows.map((r) => r.caseId)).not.toContain('case-extra');
  });

  it('binds only the chosen models’ results on the dataset’s cases, and saves the dataset and its version', async () => {
    const { d: d0, c } = await datasetDraft(10);
    const d = toggleModel(toggleModel(d0, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    expect(stepIssues('models', d, c)).toEqual([]);
    const records = boundRecords(d, c.records, c);
    expect(records).toHaveLength(20);
    expect(new Set(records.map((r) => r.case.caseId)).size).toBe(10);
    const saved = comparisonFromDraft(d, c, records);
    expect(saved).toMatchObject({
      name: 'nnUNet-3d vs UNet-baseline',
      source: 'dataset',
      cases: 10,
      dataset: 'Liver set',
      datasetRef: { id: 'ds-1', name: 'Liver set', version: 'a1b2c3d4e5f6', fingerprint: 'f0f1f2f3f4f5' },
    });
  });

  /** The example's results as another site's file: same case ids, its own import. */
  async function siteRecords(file: string, importId: string, createdAt: string, n = 24): Promise<BenchmarkRecord[]> {
    const f = exampleResultsFile('segmentation');
    const all = segRowsToRecords(await parseSegResultsFile(f.name, f.bytes), { profileId: 'p1', appVersion: 'test', datasetName: file, createdAt, importId });
    const keep = new Set(Array.from({ length: n }, (_, i) => `case${String(i + 1).padStart(3, '0')}`));
    return all.filter((r) => keep.has(r.case.caseId));
  }

  it('two results files on the same cases: the newest is used, only it is bound, and the preview counts what is saved', async () => {
    const { choice, keys } = await exampleSet(24);
    const a = await siteRecords('siteA.csv', 'a', '2026-01-01T00:00:00Z');
    const b = await siteRecords('siteB.csv', 'b', '2026-01-02T00:00:00Z');
    const c = ctx({ records: [...a, ...b], datasets: [choice], caseKeys: keys });
    let d = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1');
    const sets = datasetResultSets(d, c);
    expect(sets.map((x) => [x.key, x.cases])).toEqual([
      ['import:b', 24],
      ['import:a', 24],
    ]);
    // Both files hold both models on the same cases: the newer replaces the older.
    expect(datasetCounted(d, c)).toEqual(['import:b']);
    expect(sets[0]!.label).toMatch(/^siteB\.csv · imported /);
    d = toggleModel(toggleModel(d, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    const bound = boundRecords(d, c.records, c);
    expect(bound).toHaveLength(48);
    expect(new Set(bound.map((r) => r.datasetName))).toEqual(new Set(['siteB.csv']));
    const saved = comparisonFromDraft(d, c, bound);
    expect(saved.cases).toBe(24);
    expect(setupPreview(d, c).cases).toBe(saved.cases);
    // The other file, when chosen.
    const other = chooseDataset(d, 'import:a');
    expect(other.models).toEqual([]);
    const withA = toggleModel(toggleModel(other, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    expect(new Set(boundRecords(withA, c.records, c).map((r) => r.datasetName))).toEqual(new Set(['siteA.csv']));
    // A new dataset starts from its own default again.
    expect(chooseLibraryDataset(other, 'ds-2').dataset).toBeNull();
  });

  it('one results file per model pairs: the Leaderboard’s default files, on the dataset’s cases', async () => {
    const { choice, keys } = await exampleSet(24);
    const all = await siteRecords('x', 'x', '2026-01-01T00:00:00Z');
    const a = all.filter((r) => r.model.name === 'nnUNet-3d').map((r) => ({ ...r, datasetName: 'A.csv', importId: 'a', id: `${r.id}-a` }));
    const b = all
      .filter((r) => r.model.name === 'UNet-baseline')
      .map((r) => ({ ...r, datasetName: 'B.csv', importId: 'b', id: `${r.id}-b`, createdAt: '2026-01-02T00:00:00Z' }));
    const c = ctx({ records: [...a, ...b], datasets: [choice], caseKeys: keys });
    let d = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1');
    expect(datasetCounted(d, c)).toEqual(['import:b', 'import:a']);
    expect(modelOptions(d, c).map((o) => [o.name, o.cases])).toEqual([
      ['UNet-baseline', 24],
      ['nnUNet-3d', 24],
    ]);
    d = toggleModel(toggleModel(d, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    expect(stepIssues('models', d, c)).toEqual([]);
    const bound = boundRecords(d, c.records, c);
    expect(bound).toHaveLength(48);
    const saved = comparisonFromDraft(d, c, bound);
    expect(saved.cases).toBe(24);
    expect(setupPreview(d, c).cases).toBe(24);
  });

  it('a newer file with the same model on the same cases replaces the older, as on the Leaderboard; app results are one set', async () => {
    const { choice, keys } = await exampleSet(24);
    const a = await siteRecords('siteA.csv', 'a', '2026-01-01T00:00:00Z');
    const small = await siteRecords('small.csv', 's', '2026-03-01T00:00:00Z', 10);
    const app = (await siteRecords('run', 'x', '2026-02-01T00:00:00Z', 5)).map((r, i) => ({ ...r, id: `scored-${i}`, importId: undefined }));
    const c = ctx({ records: [...small, ...app, ...a], datasets: [choice], caseKeys: keys });
    const d = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1');
    const appKey = resultSetKey(app[0]!);
    // Newest first, as the Leaderboard lists them.
    expect(datasetResultSets(d, c).map((x) => [x.key, x.label.split(' · ')[0], x.cases])).toEqual([
      ['import:s', 'small.csv', 10],
      [appKey, 'Scored in the app', 5],
      ['import:a', 'siteA.csv', 24],
    ]);
    expect(datasetCounted(d, c)).toEqual(['import:s']);
    expect(modelOptions(d, c).map((o) => o.cases)).toEqual([10, 10]);
    // Another file, when chosen; it survives a reload of the draft.
    const chosen = chooseDataset(d, 'import:a');
    expect(datasetCounted(chosen, c)).toEqual(['import:a']);
    expect(modelOptions(chosen, c).map((o) => o.cases)).toEqual([24, 24]);
    expect(sanitizeDraft(chooseDataset(d, appKey)).dataset).toBe(appKey);
  });

  it('cases without results are left out, and the preview and table say how many', async () => {
    const { choice, keys } = await exampleSet(24);
    const extra = { ...choice, cases: [...choice.cases, ...Array.from({ length: 6 }, (_, i) => ({ caseId: `case-x${i}`, reference: false }))] };
    const c = ctx({ records: await exampleRecords(), datasets: [extra], caseKeys: keys });
    const d = toggleModel(
      toggleModel(chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1'), 'nnUNet-3d@imported', true),
      'UNet-baseline@imported',
      true
    );
    const p = setupPreview(d, c);
    expect(p.cases).toBe(24);
    expect(p.leftOut).toBe('6 cases have no results and are left out.');
    const t = casesTable(d, c, 30);
    // Covered cases only, with the rest as a count.
    expect(t.total).toBe(24);
    expect(t.uncovered).toBe(6);
    expect(t.rows.every((r) => r.has.every(Boolean))).toBe(true);
    // Nothing covered yet: the dataset's size, and nothing left out to say.
    const none = ctx({ datasets: [extra], caseKeys: keys });
    expect(setupPreview(d, none)).toMatchObject({ cases: 30, leftOut: null });
    // All covered: nothing to say.
    const full = ctx({ records: await exampleRecords(), datasets: [choice], caseKeys: keys });
    expect(setupPreview(d, full).leftOut).toBeNull();
  });

  it('a DICOM folder dataset matches results named by series UID, through the same keyed HMAC', async () => {
    const uids = Array.from({ length: 24 }, (_, i) => `1.2.826.0.1.${i + 1}`);
    const series = new Map<string, string>();
    for (const u of uids) series.set(u, await seriesCaseId(u, SALT));
    const dicom: LibraryDatasetChoice = {
      id: 'ds-1',
      name: 'CT folder',
      version: 'a1b2c3d4e5f6',
      fingerprint: 'f0f1f2f3f4f5',
      kind: 'dicom',
      cases: uids.map((u) => ({ caseId: series.get(u)!, reference: true })),
    };
    const byUid = (await exampleRecords()).map((r) => ({ ...r, case: { ...r.case, caseId: uids[Number(r.case.caseId.slice(4)) - 1]! } }));
    const d = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), 'ds-1');
    expect(datasetCoverage(d, ctx({ records: byUid, datasets: [dicom], seriesKeys: series }))!.models.map((m) => m.cases)).toEqual([24, 24]);
    // Results named any other way: say what they must be named by.
    expect(stepIssues('cases', d, ctx({ records: await exampleRecords(), datasets: [dicom], seriesKeys: series }))).toEqual([
      'Results must name each case by its series UID.',
    ]);
  });

  it('a Library entry says what kind of set it is and when it last changed', async () => {
    const kv = memoryKV();
    const entry = await importDatasetManifest(
      'p1',
      'Liver set',
      { schema: 'tamias.dataset.v1', name: 'x', task: 'segmentation', cases: [{ caseId: 'case001', imageName: 'a.nii', groundTruthAvailable: false }] },
      { data: kv, legacy: null, salt: SALT }
    );
    expect(libraryChoice(entry)).toMatchObject({ kind: 'manifest', changedAt: entry.updatedAt });
    expect(libraryChoice({ ...entry, source: 'dicom-folder' }).kind).toBe('dicom');
    expect(libraryChoice({ ...entry, source: 'example' }).kind).toBe('example');
  });

  it('keeps the dataset choice in the draft, by its Library id only', async () => {
    const store = memStore();
    const { d } = await datasetDraft();
    writeDraft('p1', d, store);
    expect(readDraft('p1', store)).toMatchObject({ source: 'dataset', libraryDataset: 'ds-1' });
    expect(sanitizeDraft({ ...d, libraryDataset: 'C:/scans/patient' }).libraryDataset).toBeNull();
    // Another source clears it.
    expect(chooseSource(d, 'import').libraryDataset).toBeNull();
    // A different dataset clears the models.
    expect(chooseLibraryDataset({ ...d, models: ['a'] }, 'ds-2')).toMatchObject({ libraryDataset: 'ds-2', models: [] });
  });

  it('opens on a dataset from the address (Library › Datasets › Compare models on it)', () => {
    expect(applyQuery(EMPTY_DRAFT, { source: 'dataset', dataset: 'ds-9' })).toMatchObject({
      type: 'segmentation',
      source: 'dataset',
      libraryDataset: 'ds-9',
    });
  });

  it('a Library entry becomes a choice of its current version', async () => {
    const kv = memoryKV();
    const entry = await importDatasetManifest(
      'p1',
      'Liver set',
      {
        schema: 'tamias.dataset.v1',
        name: 'x',
        task: 'segmentation',
        cases: [
          { caseId: 'case001', imageName: 'a.nii', referenceLabelName: 'a-mask.nii', groundTruthAvailable: true },
          { caseId: 'case002', imageName: 'b.nii', groundTruthAvailable: false },
        ],
      },
      { data: kv, legacy: null, salt: SALT }
    );
    const choice = libraryChoice(entry);
    expect(choice).toMatchObject({ id: entry.id, name: 'Liver set', version: currentVersion(entry).id });
    expect(choice.fingerprint).toBe(currentVersion(entry).fingerprint);
    expect(choice.cases).toEqual([
      { caseId: await pseudonym(SALT, 'case', 'case001'), reference: true },
      { caseId: await pseudonym(SALT, 'case', 'case002'), reference: false },
    ]);
  });
});

describe('Readers vs AI', () => {
  const SALT2 = 'e'.repeat(64);
  async function readsCtx(): Promise<{ c: SetupContext; reads: ReadsTable }> {
    const t = {
      header: ['case', 'A', 'B', 'C', 'D', 'AI'],
      rows: Array.from({ length: 12 }, (_, i) => [`c${i}`, 'yes', 'yes', i < 2 ? 'no' : 'yes', 'yes', 'yes']),
      rowNumbers: Array.from({ length: 12 }, (_, i) => i + 2),
      decimalComma: false,
    } as unknown as Table;
    const reads = await readsFromTable(t, { ai: 5, reference: null }, SALT2, '2026-12-08T10:00:00Z');
    return { c: ctx({ reads: [reads] }), reads };
  }

  it('is available, from a table of reads', () => {
    expect(isAvailable('readers')).toBe(true);
    expect(typeOption('readers').sources).toEqual(['import']);
    expect(chooseType(EMPTY_DRAFT, 'readers').source).toBe('import');
    expect(applyQuery(EMPTY_DRAFT, { kind: 'readers' })).toMatchObject({ type: 'readers', source: 'import' });
  });

  it('step 2 needs a table of reads, then the one chosen', async () => {
    const d = chooseType(EMPTY_DRAFT, 'readers');
    expect(stepIssues('cases', d, ctx())).toEqual(['Import a table of reads.']);
    const { c, reads } = await readsCtx();
    expect(stepIssues('cases', d, c)).toEqual(['Choose the reads to compare.']);
    expect(stepIssues('cases', chooseReads(d, reads.id), c)).toEqual([]);
    expect(setupPreview(chooseReads(d, reads.id), c)).toMatchObject({ cases: 12, casesNote: '4 readers' });
  });

  it('step 3 offers the AI column and needs it', async () => {
    const { c, reads } = await readsCtx();
    const d = chooseReads(chooseType(EMPTY_DRAFT, 'readers'), reads.id);
    expect(modelOptions(d, c).map((o) => [o.id, o.name, o.detail])).toEqual([['ai', 'AI', '12 cases']]);
    expect(stepIssues('models', d, c)).toEqual(['Choose the AI to set against the readers.']);
    expect(stepIssues('models', toggleModel(d, 'ai', true), c)).toEqual([]);
  });

  it('saves the AI and the readers by "Reader N", and points at the reads', async () => {
    const { c, reads } = await readsCtx();
    const d = toggleModel(chooseReads(chooseType(EMPTY_DRAFT, 'readers'), reads.id), 'ai', true);
    expect(draftName(d, c)).toBe('Readers vs AI');
    const saved = comparisonFromDraft(d, c, []);
    expect(saved).toMatchObject({
      name: 'Readers vs AI',
      type: 'readers',
      source: 'import',
      cases: 12,
      models: [
        { id: 'ai', name: 'AI' },
        { id: 'reader-1', name: 'Reader 1' },
        { id: 'reader-2', name: 'Reader 2' },
        { id: 'reader-3', name: 'Reader 3' },
        { id: 'reader-4', name: 'Reader 4' },
      ],
      results: { store: 'reads', readsId: reads.id },
    });
    // The draft keeps the reads by id only.
    expect(sanitizeDraft({ ...d, reads: 'C:/my reads.csv' }).reads).toBeNull();
    expect(sanitizeDraft(d).reads).toBe(reads.id);
  });
});
