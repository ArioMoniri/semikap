/**
 * Issue #85: two imports of the same file name are separate choices in a new
 * comparison, and the verdict, the case means and the counts always read the
 * same records (each model's newest result per case).
 */
import { describe, expect, it } from 'vitest';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile, type SegResultRow } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import {
  boundRecords,
  chooseDataset,
  chooseSource,
  chooseType,
  datasetsFor,
  EMPTY_DRAFT,
  stepIssues,
  toggleModel,
  type SetupContext,
} from '../src/lib/benchmark/comparison-setup';
import {
  countedRecords,
  countingText,
  defaultFiles,
  importKeyOf,
  isResultSetKey,
  keepFiles,
  leaderboardFiles,
  newerText,
  newestPerCase,
  parseFileChoice,
  resolveFileChoice,
  resultSetKey,
  setAsideText,
  showsFileChoice,
  splitText,
  choiceFromDialog,
  olderText,
  adoptNewer,
  whenLabel,
} from '../src/lib/benchmark/result-sets';
import { boundResults, pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import type { Comparison } from '../src/lib/benchmark/comparisons';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import { summarizeByTask } from '../src/lib/benchmark/task-summary';
import { metricMapsByModel, patientOfCase } from '../src/lib/eval/compare-records';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ComparisonsList } from '../src/components/evaluate/ComparisonsList';
import { summarizeSegmentation, type BenchmarkRecord } from '../src/lib/benchmark/types';
import { batchRecordId } from '../src/lib/benchmark/batch-pair';

async function exampleRows(): Promise<SegResultRow[]> {
  const f = exampleResultsFile('segmentation');
  return parseSegResultsFile(f.name, f.bytes);
}

/** The same file with the two models' values swapped (an edited re-export). */
const swapped = (rows: SegResultRow[]) =>
  rows.map((r) => ({ ...r, model: r.model === 'nnUNet-3d' ? 'UNet-baseline' : 'nnUNet-3d' }));

const importOf = (rows: SegResultRow[], importId: string, createdAt: string) =>
  segRowsToRecords(rows, { profileId: 'p', appVersion: 'test', datasetName: 'study.csv', createdAt, importId });

const ctx = (records: BenchmarkRecord[]): SetupContext => ({
  records,
  traces: [],
  registry: [],
  files: { images: 0, masks: 0, paired: 0 },
});

async function twoImports() {
  const rows = await exampleRows();
  const first = importOf(rows, 'aaaa1111', '2026-03-02T12:04:00Z');
  const second = importOf(swapped(rows), 'bbbb2222', '2026-03-02T12:30:00Z');
  return { first, second, all: [...first, ...second] };
}

describe('two imports of the same file name', () => {
  it('are two choices in step 2, newest first, each labelled with its import time', async () => {
    const { first, second, all } = await twoImports();
    const sets = datasetsFor('segmentation', all, new Date('2026-03-02T18:00:00Z'));
    expect(sets.map((s) => s.key)).toEqual([resultSetKey(second[0]!), resultSetKey(first[0]!)]);
    expect(sets.map((s) => [s.name, s.cases, s.models])).toEqual([
      ['study.csv', 24, 2],
      ['study.csv', 24, 2],
    ]);
    for (const s of sets) expect(s.label).toMatch(/^study\.csv · imported \S/);
    expect(new Set(sets.map((s) => s.label)).size).toBe(2);
  });

  it('a comparison of one import binds only that import', async () => {
    const { first, second, all } = await twoImports();
    let d = chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'import');
    d = chooseDataset(d, resultSetKey(first[0]!));
    d = toggleModel(toggleModel(d, 'nnUNet-3d@imported', true), 'UNet-baseline@imported', true);
    expect(stepIssues('cases', d, ctx(all))).toEqual([]);
    expect(boundRecords(d, all).map((r) => r.id)).toEqual(first.map((r) => r.id));
    d = chooseDataset(d, resultSetKey(second[0]!));
    expect(boundRecords(d, all).every((r) => r.importId === 'bbbb2222')).toBe(true);
  });

  it('a draft that held the file name (before imports were told apart) asks for a choice again', async () => {
    const { all } = await twoImports();
    const d = { ...chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'import'), dataset: 'study.csv' };
    expect(stepIssues('cases', d, ctx(all))).toEqual(['Choose the results to compare.']);
  });

  it('two imports in the same minute read differently (seconds added)', async () => {
    const rows = (await exampleRows()).slice(0, 4);
    const a = importOf(rows, 'aaaa1111', '2026-03-02T12:04:05Z');
    const b = importOf(rows, 'bbbb2222', '2026-03-02T12:04:40Z');
    const labels = datasetsFor('segmentation', [...a, ...b], new Date('2026-03-02T12:10:00Z')).map((s) => s.label);
    expect(new Set(labels).size).toBe(2);
    for (const l of labels) expect(l).toMatch(/\d\d:\d\d:\d\d$/);
  });
});

describe('the verdict, the case means and the counts read the same records', () => {
  it('when both imports are shown together, each model counts its newest result per case', async () => {
    const { second, all } = await twoImports();
    const counted = newestPerCase(all);
    expect(counted.setAside).toBe(48);
    expect(counted.records.map((r) => r.id)).toEqual(second.map((r) => r.id));

    // Case means: 24 cases per model (not 48), and the newest import's values.
    const means = summarizeSegmentation(counted.records);
    expect(means.map((m) => m.cases)).toEqual([24, 24]);
    const alone = summarizeSegmentation(second);
    expect(means).toEqual(alone);

    // The verdict on what the page shows is the verdict on the newest import alone,
    // and its better model is the one with the higher case-mean Dice.
    const verdict = pairedAtDefaults(counted.records)!;
    expect(verdict).toEqual(pairedAtDefaults(second));
    const best = [...means].sort((x, y) => y.meanDice - x.meanDice)[0]!;
    expect(verdict.names.a).toBe(best.modelName);
  });

  it('leaves everything in when no model has two results for a case', async () => {
    const { first } = await twoImports();
    expect(newestPerCase(first)).toEqual({ records: first, setAside: 0, fromOtherFile: 0, splitFiles: [] });
  });
});

describe('which import a record came from', () => {
  const rec = (id: string, extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord => ({
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'p',
    datasetName: 'd.csv',
    task: 'segmentation',
    model: { name: 'm', version: 'imported', sha256: '' },
    case: { caseId: 'c1', imageName: 'c1' },
    runtime: { provider: 'imported', inferMs: NaN, totalMs: NaN },
    createdAt: '2026-01-01T00:00:00Z',
    appVersion: 't',
    ...extra,
  });

  it('is stored on new records, and read from the id on older ones', () => {
    expect(importKeyOf(rec('x', { importId: 'feedbeef' }))).toBe('feedbeef');
    expect(importKeyOf(rec('imported:m:c1:0123abcd'))).toBe('0123abcd');
    expect(importKeyOf(rec('imported:m:c1:0123abcd~2'))).toBe('0123abcd');
    // Before ids were unique: the import's time tells two imports apart.
    expect(importKeyOf(rec('imported:m:c1'))).toBe('at:2026-01-01T00:00:00Z');
    expect(importKeyOf(rec('imported:m:c1~2', { createdAt: '2026-02-01T00:00:00Z' }))).toBe('at:2026-02-01T00:00:00Z');
    const runId = batchRecordId({ name: 'm', version: '1' }, 'c1', 'wasm', 'run12345');
    expect(importKeyOf(rec(runId, { model: { name: 'm', version: '1', sha256: '' } }))).toBe('run12345');
    // Anything else (scored in the app, one case at a time) is one set per task, whatever its dataset name.
    expect(importKeyOf(rec('3f1c-uuid'))).toBe('');
    expect(resultSetKey(rec('3f1c-uuid'))).toMatch(/^name:[0-9a-f]{8}$/);
    expect(resultSetKey(rec('3f1c-uuid', { datasetName: 'e.csv' }))).toBe(resultSetKey(rec('3f1c-uuid')));
    expect(resultSetKey(rec('3f1c-uuid', { task: 'classification' }))).not.toBe(resultSetKey(rec('3f1c-uuid')));
  });

  it('keys a set without its file name, so a draft can keep the key', () => {
    const named = rec('x', { importId: 'feedbeef', datasetName: 'Jane Doe study.csv' });
    expect(resultSetKey(named)).toBe('import:feedbeef');
    expect(resultSetKey(rec('3f1c-uuid', { datasetName: 'Jane Doe study.csv' }))).not.toMatch(/Jane/);
    expect(isResultSetKey('import:feedbeef')).toBe(true);
    expect(isResultSetKey(resultSetKey(rec('3f1c-uuid')))).toBe(true);
    // What older drafts kept (a key with the name, or the name alone) is not a key.
    for (const old of ['import:feedbeef|study.csv', 'name|study.csv', 'study.csv', '', 3, null])
      expect(isResultSetKey(old), String(old)).toBe(false);
  });

  it('labels times plainly: the time today, the date before', () => {
    const now = new Date(2026, 2, 2, 18, 0);
    expect(whenLabel(new Date(2026, 2, 2, 12, 4).toISOString(), now)).toBe('12:04');
    expect(whenLabel(new Date(2026, 2, 1, 9, 30).toISOString(), now)).toBe('1 Mar, 09:30');
    expect(whenLabel(new Date(2025, 11, 3, 9, 30).toISOString(), now)).toBe('3 Dec 2025, 09:30');
  });
});

/** The re-export as some tools write it: no patient ids and no HD95. */
const bare = (rows: SegResultRow[]) => rows.map(({ patientId: _p, hd95Mm: _h, ...r }) => r);

const savedOver = (records: BenchmarkRecord[]): Comparison => ({
  schema: 'tamias.comparison.v1',
  id: 'cmp-0011223344556677',
  name: 'nnUNet-3d vs UNet-baseline',
  type: 'segmentation',
  source: 'import',
  models: [
    { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
    { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
  ],
  cases: 24,
  dataset: 'study.csv',
  results: { store: 'benchmark-records', recordIds: records.map((r) => r.id) },
  createdAt: '2026-03-02T12:05:00Z',
  updatedAt: '2026-03-02T12:05:00Z',
});

describe('a comparison saved before imports were told apart (bound to both)', () => {
  async function scenario() {
    const rows = await exampleRows();
    const v1 = importOf(rows, 'aaaa1111', '2026-03-02T12:04:00Z');
    const v2 = importOf(bare(swapped(rows)), 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...v1, ...v2];
    return { v1, v2, all, c: savedOver(all) };
  }

  it('counts the newest result per model and case, as the Leaderboard does, and keeps every bound id', async () => {
    const { v2, all, c } = await scenario();
    const bound = boundResults(c, all);
    expect(bound.changed).toBe(false);
    expect(bound.all.map((r) => r.id)).toEqual(all.map((r) => r.id));
    expect(bound.records.map((r) => r.id)).toEqual(v2.map((r) => r.id));
    expect(bound.setAside).toBe(48);
    expect(c.results.store === 'benchmark-records' && c.results.recordIds).toEqual(all.map((r) => r.id));
  });

  it("the list's verdict is the page's: the newest import's, on 24 cases with no patients from the older one", async () => {
    const { v2, all, c } = await scenario();
    // The page shows bound.all through the results view, which counts newestPerCase of it.
    const page = pairedAtDefaults(newestPerCase(boundResults(c, all).all).records)!;
    const list = pairedAtDefaults(boundResults(c, all).records)!;
    expect(list).toEqual(page);
    expect(page).toEqual(pairedAtDefaults(v2));
    expect(page.verdict.sentence).toMatch(/across 24 cases\.$/);
    // Merging every bound result would pair by the older import's patients instead.
    expect(pairedAtDefaults(all)!.verdict.sentence).toMatch(/patients/);

    // The list row itself (the real component), against a comparison of the newest import alone.
    const row = (cmp: Comparison, records: BenchmarkRecord[]) =>
      renderToStaticMarkup(
        createElement(ComparisonsList, {
          list: [cmp],
          loaded: true,
          records,
          onNew() {},
          onExample() {},
          onOpenLeaderboard() {},
          onSaveResults() {},
        })
      ).match(/data-chip="([^"]+)"/)?.[1];
    expect(row(c, all)).toBe(page.verdict.chip);
    expect(row(c, all)).toBe(row(savedOver(v2), v2));
  });
});

describe('two files that share case ids', () => {
  const asFile = (rows: SegResultRow[], datasetName: string, importId: string, createdAt: string) =>
    segRowsToRecords(rows, { profileId: 'p', appVersion: 'test', datasetName, createdAt, importId });

  it('are different cases: neither replaces the other, and each pairs within its file', async () => {
    const rows = await exampleRows();
    const a = asFile(rows, 'siteA.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const b = asFile(swapped(rows), 'siteB.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...a, ...b];
    expect(newestPerCase(all)).toEqual({ records: all, setAside: 0, fromOtherFile: 0, splitFiles: ['siteA.csv', 'siteB.csv'] });
    const maps = metricMapsByModel(all, 'dice');
    for (const m of maps.values()) expect(m.size).toBe(48);
    const nn = maps.get('nnUNet-3d@imported')!;
    expect(nn.get('case001 · siteA.csv')).toBe(rows.find((r) => r.caseId === 'case001' && r.model === 'nnUNet-3d')!.dice);
    expect(nn.get('case001 · siteB.csv')).toBe(rows.find((r) => r.caseId === 'case001' && r.model === 'UNet-baseline')!.dice);
    const p001 = rows.find((r) => r.caseId === 'case001')!.patientId!;
    // Patients are kept apart the same way: siteA's P001 and siteB's P001 are two clusters.
    const patientOf = patientOfCase(all);
    expect(patientOf('case001 · siteA.csv')).toBe(`${p001} · siteA.csv`);
    expect(patientOf('case001 · siteB.csv')).toBe(`${p001} · siteB.csv`);
    const patients = new Set(rows.map((r) => r.patientId)).size;
    expect(new Set([...nn.keys()].map(patientOf)).size).toBe(2 * patients);
    expect(pairedAtDefaults(all)!.verdict.sentence).toContain(`${2 * patients} patients, 48 cases`);
  });

  it('every count agrees: the runs line, the case means and the verdict all see 48 cases', async () => {
    const rows = await exampleRows();
    const all = [
      ...asFile(rows, 'siteA.csv', 'aaaa1111', '2026-03-02T12:04:00Z'),
      ...asFile(swapped(rows), 'siteB.csv', 'bbbb2222', '2026-03-02T12:30:00Z'),
    ];
    const counted = newestPerCase(all);
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 96, models: 2, cases: 48 });
    expect(summarizeByTask(counted.records).sentence).toBe('96 segmentation runs (2 models, 48 cases); no classification runs yet.');
    expect(summarizeSegmentation(counted.records).map((m) => m.cases)).toEqual([48, 48]);
    const answer = pairedAtDefaults(counted.records)!;
    const primary = answer.verdict.perMetric[0]!.evidence;
    expect([primary.n, primary.unit, primary.units]).toEqual([48, 'patient', 36]);
    // The page says the cases were kept apart, naming the files (shown, not stored).
    expect(splitText(counted.splitFiles)).toBe('Cases with the same id in siteA.csv and siteB.csv are counted separately.');
    expect(splitText(['a.csv', 'b.csv', 'c.csv'])).toBe('Cases with the same id in a.csv, b.csv and c.csv are counted separately.');
    // And so does the report.
    const html = generateHtmlReport({ profileName: 'Local', generatedAt: '2026-03-02', records: counted.records, summary: [] });
    expect(html).toContain('Cases with the same id in siteA.csv and siteB.csv are counted separately.');
  });

  it('a re-export of one model under a new name replaces the earlier file, and is called that', async () => {
    const rows = await exampleRows();
    const nnRows = rows.filter((r) => r.model === 'nnUNet-3d');
    const all = [
      ...asFile(nnRows, 'a.csv', 'aaaa1111', '2026-03-02T12:04:00Z'),
      ...asFile(rows.filter((r) => r.model === 'UNet-baseline'), 'b.csv', 'bbbb2222', '2026-03-02T12:10:00Z'),
      ...asFile(nnRows, 'a-v2.csv', 'cccc3333', '2026-03-02T12:30:00Z'),
    ];
    const counted = newestPerCase(all);
    expect(counted).toMatchObject({ setAside: 24, fromOtherFile: 24, splitFiles: [] });
    expect(setAsideText(counted.setAside, counted.fromOtherFile)).toBe(
      "24 results for the same model and case from an earlier file are left out: each model's last result per case is used."
    );
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 48, models: 2, cases: 24 });
  });

  it('still pair across files when each file holds one model', async () => {
    const rows = await exampleRows();
    const a = asFile(rows.filter((r) => r.model === 'nnUNet-3d'), 'a.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const b = asFile(rows.filter((r) => r.model === 'UNet-baseline'), 'b.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...a, ...b];
    const maps = metricMapsByModel(all, 'dice');
    expect([...maps.values()].map((m) => m.size)).toEqual([24, 24]);
    expect(maps.get('nnUNet-3d@imported')!.has('case001')).toBe(true);
    expect(pairedAtDefaults(all)).toEqual(pairedAtDefaults(asFile(rows, 'one.csv', 'cccc3333', '2026-03-02T12:04:00Z')));
  });
});

describe('repeated results and their wording', () => {
  it('a row repeated within one file counts once, and is called repeated, not older', async () => {
    const rows = await exampleRows();
    const twice = importOf([...rows, ...rows], 'aaaa1111', '2026-03-02T12:04:00Z');
    expect(newestPerCase(twice).setAside).toBe(48);
    expect(setAsideText(48)).toBe("48 repeated results for the same model and case are left out: each model's last result per case is used.");
    expect(setAsideText(1)).toBe("1 repeated result for the same model and case is left out: each model's last result per case is used.");
    expect(setAsideText(50, 2)).toBe(
      "48 repeated results and 2 from an earlier file, for the same model and case, are left out: each model's last result per case is used."
    );
    expect(setAsideText(1, 1)).toBe("1 result for the same model and case from an earlier file is left out: each model's last result per case is used.");
  });

  it('the report says how many were left out', () => {
    const html = (setAside?: number) =>
      generateHtmlReport({ profileName: 'Local', generatedAt: '2026-03-02', records: [], summary: [], ...(setAside ? { setAside } : {}) });
    expect(html(48)).toContain('48 repeated results for the same model and case are left out');
    expect(
      generateHtmlReport({ profileName: 'Local', generatedAt: '2026-03-02', records: [], summary: [], setAside: 24, setAsideFromOtherFile: 24 })
    ).toContain('24 results for the same model and case from an earlier file are left out');
    expect(html()).not.toContain('repeated result');
  });

  it('two imports in the same second are numbered', async () => {
    const rows = (await exampleRows()).slice(0, 4);
    const a = importOf(rows, 'aaaa1111', '2026-03-02T12:04:05Z');
    const b = importOf(rows, 'bbbb2222', '2026-03-02T12:04:05Z');
    const labels = datasetsFor('segmentation', [...a, ...b], new Date('2026-03-02T12:10:00Z')).map((s) => s.label);
    expect(new Set(labels).size).toBe(2);
    expect(labels.filter((l) => l.endsWith(' (2)'))).toHaveLength(1);
  });
});

/**
 * Issue #87 / #95: the Leaderboard counts the files the person chose, never
 * pairs two files unless both were chosen, and an import never changes its
 * verdict without saying so.
 */
describe('which files the Leaderboard counts', () => {
  const NOW = new Date('2026-03-02T18:00:00Z');
  const asFile = (rows: SegResultRow[], datasetName: string, importId: string, createdAt: string) =>
    segRowsToRecords(rows, { profileId: 'p', appVersion: 'test', datasetName, createdAt, importId });
  const onlyModel = (rows: SegResultRow[], model: string) => rows.filter((r) => r.model === model);
  const keyOf = (rs: BenchmarkRecord[]) => resultSetKey(rs[0]!);

  async function sites() {
    const rows = await exampleRows();
    const siteA = asFile(rows, 'siteA.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const siteB = asFile(swapped(onlyModel(rows, 'nnUNet-3d')), 'siteB.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    return { rows, siteA, siteB, all: [...siteA, ...siteB] };
  }

  it('the default counts every file, except one a newer file replaces for the same model and cases', async () => {
    const rows = await exampleRows();
    // nnunet.csv, then unet.csv: one model each, the same cases. They pair by default.
    const nn = asFile(onlyModel(rows, 'nnUNet-3d'), 'nnunet.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const un = asFile(onlyModel(rows, 'UNet-baseline'), 'unet.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const sets = leaderboardFiles([...nn, ...un], NOW);
    expect(defaultFiles(sets)).toEqual([keyOf(un), keyOf(nn)]);
    const r = resolveFileChoice(sets, null);
    expect([r.chosen, r.newer, r.leftOut]).toEqual([[keyOf(un), keyOf(nn)], [], []]);
    const counted = countedRecords([...nn, ...un], r.chosen);
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 48, models: 2, cases: 24 });
    expect(pairedAtDefaults(counted.records)).toEqual(pairedAtDefaults(asFile(rows, 'both.csv', 'cccc3333', '2026-03-02T12:00:00Z')));
    // The same file imported again: the newer import counts, the older is said to be left out.
    const again = asFile(onlyModel(rows, 'nnUNet-3d'), 'nnunet.csv', 'dddd4444', '2026-03-02T13:00:00Z');
    const three = leaderboardFiles([...nn, ...un, ...again], NOW);
    const r3 = resolveFileChoice(three, null);
    expect(r3.chosen).toEqual([keyOf(again), keyOf(un)]);
    expect(r3.leftOut).toEqual([keyOf(nn)]);
    expect(olderText(three, r3.leftOut)).toBe(
      `An older file, ${three[2]!.label}, is not counted: it reports nnUNet-3d on 24 cases, and a newer file reports it on all 24.`
    );
  });

  it('scenario 1: siteA has A and B, siteB only A; never paired across files unless both are chosen', async () => {
    const { siteA, siteB, all } = await sites();
    const sets = leaderboardFiles(all, NOW);
    expect(sets.map((s) => [s.name, s.models, s.tasks])).toEqual([
      ['siteB.csv', 1, ['segmentation']],
      ['siteA.csv', 2, ['segmentation']],
    ]);
    expect(showsFileChoice(sets)).toBe(true);
    // siteB reports model A on siteA's cases, so siteA is left out and said to be; nothing is paired across sites.
    const r = resolveFileChoice(sets, null);
    expect(r.chosen).toEqual([keyOf(siteB)]);
    expect(r.leftOut).toEqual([keyOf(siteA)]);
    // siteB re-reports one of siteA's two models: the notice says which, and that the other is not counted.
    expect(olderText(sets, r.leftOut)).toBe(
      `An older file, ${sets[1]!.label}, is not counted: it reports nnUNet-3d and UNet-baseline on 24 cases, ` +
        'and a newer file reports UNet-baseline on all 24. Choose Change to count it as well.'
    );
    const counted = countedRecords(all, r.chosen);
    expect(counted.records.every((r) => r.datasetName === 'siteB.csv')).toBe(true);
    expect(pairedAtDefaults(counted.records)).toBeNull();
    // The old rule paired model A (siteB) with model B (siteA): that is what is gone.
    expect(newestPerCase(all).fromOtherFile).toBe(24);
    // Choosing siteA alone gives siteA's verdict; the report says which file counted.
    const mine = choiceFromDialog(sets, [keyOf(siteA)]);
    expect(mine).toEqual({ chosen: [keyOf(siteA)], seen: [keyOf(siteB), keyOf(siteA)] });
    const picked = resolveFileChoice(sets, mine);
    expect([picked.chosen, picked.newer, picked.leftOut]).toEqual([[keyOf(siteA)], [], []]);
    expect(pairedAtDefaults(countedRecords(all, picked.chosen).records)).toEqual(pairedAtDefaults(siteA));
    expect(countingText(sets, picked.chosen)).toBe(`Counting results from ${sets[1]!.label} (2 models).`);
    const html = generateHtmlReport({
      profileName: 'Local',
      generatedAt: '2026-03-02',
      records: countedRecords(all, picked.chosen).records,
      summary: [],
      countedFrom: countingText(sets, picked.chosen),
    });
    expect(html).toContain(`Counting results from ${sets[1]!.label} (2 models).`);
    // Both chosen: then the page says what was replaced.
    expect(countedRecords(all, [keyOf(siteA), keyOf(siteB)]).fromOtherFile).toBe(24);
    expect(countingText(sets, [keyOf(siteA), keyOf(siteB)])).toBe(
      `Counting results from ${sets[1]!.label} (2 models) and ${sets[0]!.label} (1 model).`
    );
  });

  it('scenario 2: once files are chosen, a new file for the task is offered, never used on its own', async () => {
    const { rows, siteA, all } = await sites();
    const mine = choiceFromDialog(leaderboardFiles(all, NOW), [keyOf(siteA)])!;
    const verdict = pairedAtDefaults(countedRecords(all, [keyOf(siteA)]).records);

    // siteB again, now with model B.
    const siteB2 = asFile(onlyModel(rows, 'UNet-baseline'), 'siteB.csv', 'cccc3333', '2026-03-02T13:00:00Z');
    const third = [...all, ...siteB2];
    const sets = leaderboardFiles(third, NOW);
    const after = resolveFileChoice(sets, mine);
    expect(after.chosen).toEqual([keyOf(siteA)]);
    expect(after.newer).toEqual([keyOf(siteB2)]);
    expect(pairedAtDefaults(countedRecords(third, after.chosen).records)).toEqual(verdict);
    expect(newerText(sets, after.newer)).toBe(`A newer file was added: ${sets[0]!.label} (1 model). Use it?`);
    // Keep current: not offered again.
    expect(resolveFileChoice(sets, keepFiles(mine, after.newer)).newer).toEqual([]);
    // Use it: added, and a chosen file it replaces for the same model and cases goes.
    const used = adoptNewer(sets, mine, after.newer);
    expect(used.chosen).toEqual([keyOf(siteB2)]);
    expect(resolveFileChoice(sets, used).newer).toEqual([]);
  });

  it('scenario 3: study.csv then study_v2.csv is not counted twice', async () => {
    const rows = await exampleRows();
    const v1 = asFile(rows, 'study.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const v2 = asFile(swapped(rows), 'study_v2.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...v1, ...v2];
    const first = resolveFileChoice(leaderboardFiles(all, NOW), null);
    expect([first.chosen, first.leftOut]).toEqual([[keyOf(v2)], [keyOf(v1)]]);
    const counted = countedRecords(all, first.chosen);
    expect(counted.all).toHaveLength(48);
    expect([counted.setAside, counted.splitFiles]).toEqual([0, []]);
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 48, models: 2, cases: 24 });
    // The old rule split the shared case ids and counted 48 cases.
    expect(summarizeByTask(newestPerCase(all).records).segmentation.cases).toBe(48);

    // study.csv chosen in the dialog, then study_v2.csv arrives: offered, then used in its place.
    const mine = { chosen: [keyOf(v1)], seen: [keyOf(v1)] };
    const sets = leaderboardFiles(all, NOW);
    const later = resolveFileChoice(sets, mine);
    expect(later.chosen).toEqual([keyOf(v1)]);
    expect(later.newer).toEqual([keyOf(v2)]);
    expect(adoptNewer(sets, mine, later.newer).chosen).toEqual([keyOf(v2)]);
  });

  it('old A+B, then new A+C on the same cases: A is counted once, from the newer file', async () => {
    const rows = await exampleRows();
    const old = asFile(rows, 'old.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const renamed = rows.map((r) => (r.model === 'UNet-baseline' ? { ...r, model: 'C' } : r));
    const fresh = asFile(renamed, 'new.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...old, ...fresh];
    const sets = leaderboardFiles(all, NOW);
    const r = resolveFileChoice(sets, null);
    expect([r.chosen, r.leftOut]).toEqual([[keyOf(fresh)], [keyOf(old)]]);
    const counted = countedRecords(all, r.chosen);
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 48, models: 2, cases: 24 });
    expect(counted.records.filter((x) => x.model.name === 'nnUNet-3d')).toHaveLength(24);
    expect(counted.records.every((x) => x.datasetName === 'new.csv')).toBe(true);
    expect(pairedAtDefaults(counted.records)).toEqual(pairedAtDefaults(fresh));
    expect(olderText(sets, r.leftOut)).toBe(
      `An older file, ${sets[1]!.label}, is not counted: it reports nnUNet-3d and UNet-baseline on 24 cases, ` +
        'and a newer file reports nnUNet-3d on all 24. Choose Change to count it as well.'
    );
  });

  it('a newer file that fixes 5 of 24 cases: the notice gives the numbers', async () => {
    const rows = await exampleRows();
    const old = asFile(rows, 'old.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const five = new Set([...new Set(rows.map((r) => r.caseId))].slice(0, 5));
    const fix = asFile(rows.filter((r) => five.has(r.caseId)), 'fix.csv', 'bbbb2222', '2026-03-02T12:30:00Z');
    const all = [...old, ...fix];
    const sets = leaderboardFiles(all, NOW);
    const r = resolveFileChoice(sets, null);
    expect([r.chosen, r.leftOut]).toEqual([[keyOf(fix)], [keyOf(old)]]);
    expect(summarizeByTask(countedRecords(all, r.chosen).records).segmentation.cases).toBe(5);
    expect(olderText(sets, r.leftOut)).toBe(
      `An older file, ${sets[1]!.label}, is not counted: it reports nnUNet-3d and UNet-baseline on 24 cases, ` +
        'and a newer file reports them on 5 of these. Choose Change to count it as well.'
    );
  });

  it('three files in a row: A+B, then A, then B; then a fourth A+B', async () => {
    const rows = await exampleRows();
    const f1 = asFile(rows, 'a.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const f2 = asFile(onlyModel(rows, 'nnUNet-3d'), 'b.csv', 'bbbb2222', '2026-03-02T12:10:00Z');
    const f3 = asFile(onlyModel(rows, 'UNet-baseline'), 'c.csv', 'cccc3333', '2026-03-02T12:20:00Z');
    const all = [...f1, ...f2, ...f3];
    const sets = leaderboardFiles(all, NOW);
    const r = resolveFileChoice(sets, null);
    expect([r.chosen, r.leftOut]).toEqual([[keyOf(f3), keyOf(f2)], [keyOf(f1)]]);
    const counted = countedRecords(all, r.chosen);
    expect([counted.setAside, counted.splitFiles]).toEqual([0, []]);
    expect(summarizeByTask(counted.records).segmentation).toEqual({ runs: 48, models: 2, cases: 24 });
    expect(pairedAtDefaults(counted.records)).toEqual(pairedAtDefaults(f1));
    expect(olderText(sets, r.leftOut)).toBe(
      `An older file, ${sets[2]!.label}, is not counted: it reports nnUNet-3d and UNet-baseline on 24 cases, ` +
        'and newer files report them on all 24.'
    );
    // A fourth file with both models: it alone counts, and each older file is named once.
    const f4 = asFile(rows, 'd.csv', 'dddd4444', '2026-03-02T12:30:00Z');
    const four = leaderboardFiles([...all, ...f4], NOW);
    const r4 = resolveFileChoice(four, null);
    expect([r4.chosen, r4.leftOut]).toEqual([[keyOf(f4)], [keyOf(f3), keyOf(f2), keyOf(f1)]]);
    expect(olderText(four, r4.leftOut)).toBe(
      [
        `Older files are not counted. ${four[1]!.label} reports UNet-baseline on 24 cases, and a newer file reports it on all 24.`,
        `${four[2]!.label} reports nnUNet-3d on 24 cases, and a newer file reports it on all 24.`,
        `${four[3]!.label} reports nnUNet-3d and UNet-baseline on 24 cases, and newer files report them on all 24.`,
      ].join(' ')
    );
  });

  it('a new task counts on its own: nothing is stored until a choice is made, and only its own task is offered', async () => {
    const rows = await exampleRows();
    const seg = asFile(rows, 'seg.csv', 'aaaa1111', '2026-03-02T12:04:00Z');
    const cls = seg.map((r) => ({ ...r, id: `${r.id}-c`, task: 'classification' as const, importId: 'bbbb2222', datasetName: 'cls.csv' }));
    const both = [...seg, ...cls];
    const sets = leaderboardFiles(both, NOW);
    expect(showsFileChoice(sets)).toBe(false);
    expect(resolveFileChoice(sets, null).chosen.sort()).toEqual([keyOf(seg), keyOf(cls)].sort());
    expect(countedRecords(both, resolveFileChoice(sets, null).chosen).records).toHaveLength(96);
    // A dialog choice equal to the default stores nothing.
    expect(choiceFromDialog(sets, [keyOf(seg), keyOf(cls)])).toBeNull();

    // Segmentation chosen by hand (two files), then classification arrives: it counts, unasked.
    const seg2 = asFile(swapped(rows), 'seg2.csv', 'cccc3333', '2026-03-02T12:10:00Z');
    const mine = choiceFromDialog(leaderboardFiles([...seg, ...seg2], NOW), [keyOf(seg)])!;
    expect(mine.chosen).toEqual([keyOf(seg)]);
    const now = leaderboardFiles([...seg, ...seg2, ...cls], NOW);
    const r = resolveFileChoice(now, mine);
    expect(r.chosen).toEqual([keyOf(cls), keyOf(seg)]);
    expect(r.newer).toEqual([]);
    expect(countedRecords([...seg, ...seg2, ...cls], r.chosen).records).toHaveLength(96);
  });

  it('results scored in the app (no import) are one set per task, whatever each case file is called', async () => {
    const rows = (await exampleRows()).filter((r) => ['case001', 'case002', 'case003'].includes(r.caseId));
    expect(rows).toHaveLength(6);
    // Scored one case at a time: no import id, and the dataset name is that case's mask file.
    const scored = rows.map((r, i) => {
      const [rec] = segRowsToRecords([r], { profileId: 'p', appVersion: 'test', datasetName: `${r.caseId}-mask.nii.gz`, createdAt: `2026-03-02T12:0${i}:00Z`, importId: 'x' });
      const viewer: BenchmarkRecord = { ...rec!, id: `viewer-${i}` };
      delete viewer.importId;
      return viewer;
    });
    const sets = leaderboardFiles(scored, NOW);
    expect(sets.map((s) => [s.label, s.cases, s.models])).toEqual([['Scored in the app', 3, 2]]);
    expect(showsFileChoice(sets)).toBe(false);
    const r = resolveFileChoice(sets, null);
    expect([r.newer, r.leftOut]).toEqual([[], []]);
    expect(summarizeByTask(countedRecords(scored, r.chosen).records).segmentation).toEqual({ runs: 6, models: 2, cases: 3 });
  });

  it('every count agrees for any choice: runs line, case means and verdict', async () => {
    const { siteA, siteB, all } = await sites();
    for (const chosen of [[keyOf(siteA)], [keyOf(siteB)], [keyOf(siteA), keyOf(siteB)]]) {
      const counted = countedRecords(all, chosen);
      const byTask = summarizeByTask(counted.records).segmentation;
      const means = summarizeSegmentation(counted.records);
      expect(means.length).toBe(byTask.models);
      for (const m of means) expect(m.cases).toBeLessThanOrEqual(byTask.cases);
      const answer = pairedAtDefaults(counted.records);
      if (byTask.models < 2) expect(answer).toBeNull();
      else expect(answer!.verdict.perMetric[0]!.evidence.n).toBe(byTask.cases);
    }
  });

  it('a stored choice keeps only set keys, and a task whose files are gone counts its default', async () => {
    const { siteA, siteB, all } = await sites();
    expect(parseFileChoice(JSON.stringify({ chosen: [keyOf(siteB), 'siteB.csv'], seen: [keyOf(siteA), 3] }))).toEqual({
      chosen: [keyOf(siteB)],
      seen: [keyOf(siteA)],
    });
    for (const bad of ['', 'nope', '[]', 'null', '{"chosen":"x"}']) expect(parseFileChoice(bad)).toBeNull();
    const sets = leaderboardFiles(all, NOW);
    expect(resolveFileChoice(sets, { chosen: ['import:gone'], seen: ['import:gone'] }).chosen).toEqual([keyOf(siteB)]);
    // Stored keys hold no file name.
    expect(JSON.stringify(choiceFromDialog(sets, [keyOf(siteA)]))).not.toMatch(/site/);
  });
});
