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
  type SetupContext,
  type SetupDraft,
} from '../src/lib/benchmark/comparison-setup';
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
  it('offers the comparison types, with Detection and Readers vs AI not available yet', () => {
    expect(TYPE_OPTIONS.map((t) => t.id)).toEqual([
      'segmentation',
      'classification',
      'agent-workups',
      'foundation',
      'detection',
      'readers',
    ]);
    expect(TYPE_OPTIONS.filter((t) => t.sources.length === 0).map((t) => t.id)).toEqual(['detection', 'readers']);
    for (const t of TYPE_OPTIONS) expect(t.description.length).toBeLessThanOrEqual(120);
  });

  it('needs an available type', () => {
    expect(stepIssues('type', EMPTY_DRAFT, ctx())).toEqual(['Choose what you are comparing.']);
    expect(stepIssues('type', { ...EMPTY_DRAFT, type: 'readers' }, ctx())[0]).toMatch(/not available/);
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
