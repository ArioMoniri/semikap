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
import { importKeyOf, newestPerCase, resultSetKey, whenLabel } from '../src/lib/benchmark/result-sets';
import { pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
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
    expect(newestPerCase(first)).toEqual({ records: first, setAside: 0 });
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
    // Anything else is grouped by its dataset name, as before.
    expect(importKeyOf(rec('3f1c-uuid'))).toBe('');
    expect(resultSetKey(rec('3f1c-uuid'))).toBe('name|d.csv');
  });

  it('labels times plainly: the time today, the date before', () => {
    const now = new Date(2026, 2, 2, 18, 0);
    expect(whenLabel(new Date(2026, 2, 2, 12, 4).toISOString(), now)).toBe('12:04');
    expect(whenLabel(new Date(2026, 2, 1, 9, 30).toISOString(), now)).toBe('1 Mar, 09:30');
    expect(whenLabel(new Date(2025, 11, 3, 9, 30).toISOString(), now)).toBe('3 Dec 2025, 09:30');
  });
});
