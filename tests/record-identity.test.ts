/**
 * Result identity: every stored result has its own id, so a saved comparison
 * keeps exactly the results it was made from. Two imports that share model
 * and case names, two runs of the same pair and one model at two versions
 * stay apart; results stored before ids were unique are all kept, each under
 * an id of its own; the example is still added only once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile, readSegResults, type SegResultRow } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { batchRecordId } from '../src/lib/benchmark/batch-pair';
import { listRecords, parseNdjson, serializeNdjson, withUniqueIds } from '../src/lib/benchmark/store';
import { EXAMPLE_RESULT_SET, addExampleDatasetResults, addExampleResults } from '../src/lib/benchmark/example-import';
import { EXAMPLE_DATASET_CASE } from '../src/lib/datasets/store';
import { boundResults, comparisonsUsing, pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import { createComparison, type NewComparison } from '../src/lib/benchmark/comparisons';
import { memoryKV } from '../src/lib/state/profile-data';
import { useBenchmarkStore } from '../src/lib/state/benchmarkStore';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

async function exampleRows(): Promise<SegResultRow[]> {
  const f = exampleResultsFile('segmentation');
  return parseSegResultsFile(f.name, f.bytes);
}

const imported = (rows: SegResultRow[], importId?: string) =>
  segRowsToRecords(rows, {
    profileId: 'p1',
    appVersion: 'test',
    datasetName: 'segmentation-results.csv',
    createdAt: '2026-01-01T00:00:00Z',
    ...(importId ? { importId } : {}),
  });

/** The same file with the two models' names swapped: same names and cases, the opposite answer. */
const swapped = (rows: SegResultRow[]) =>
  rows.map((r) => ({ ...r, model: r.model === 'nnUNet-3d' ? 'UNet-baseline' : 'nnUNet-3d' }));

const comparisonOf = (records: readonly BenchmarkRecord[]): NewComparison => ({
  name: 'First import',
  type: 'segmentation',
  source: 'import',
  models: [
    { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
    { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
  ],
  cases: 24,
  dataset: 'segmentation-results.csv',
  results: { store: 'benchmark-records', recordIds: records.map((r) => r.id) },
});

/** What the app holds after both imports: records merged by id, as the Leaderboard store does. */
const mergedById = (...sets: BenchmarkRecord[][]) => [...new Map(sets.flat().map((r) => [r.id, r])).values()];

describe('imported results', () => {
  it('two imports with the same model and case names leave the first comparison unchanged', async () => {
    const rows = await exampleRows();
    const first = imported(rows);
    const c = await createComparison('p1', comparisonOf(first), { store: memoryKV() });
    const before = pairedAtDefaults(first)!;

    const second = imported(swapped(rows));
    const all = mergedById(first, second);
    expect(all).toHaveLength(first.length + second.length);

    const bound = boundResults(c, all);
    expect(bound.changed).toBe(false);
    expect(bound.records).toEqual(first);
    expect(pairedAtDefaults(bound.records)!.verdict).toEqual(before.verdict);
    // Mixed in, the second import would have turned the answer round.
    expect(pairedAtDefaults(second)!.names).toEqual({ a: 'UNet-baseline', b: 'nnUNet-3d' });
  });

  it('an import with missing (NaN) cells keeps every row under its own id, and stays bound', async () => {
    // 2 models × 12 cases; Dice is NaN for Alpha on c3 and empty for Beta on c7, HD95 NA once.
    const lines = ['caseId,model,dice,hd95'];
    for (let i = 1; i <= 12; i++) {
      for (const m of ['Alpha', 'Beta']) {
        const gap = (m === 'Alpha' && i === 3 ? 'NaN' : m === 'Beta' && i === 7 ? '' : null) ?? (m === 'Alpha' ? 0.9 : 0.8) - (i % 3) * 0.01;
        lines.push(`c${i},${m},${gap},${m === 'Beta' && i === 5 ? 'NA' : 9 + (i % 4) / 10}`);
      }
    }
    const { rows, missing } = readSegResults(lines.join('\n'));
    expect(rows).toHaveLength(24);
    expect(missing.dice).toHaveLength(2);

    const first = imported(rows);
    expect(new Set(first.map((r) => r.id)).size).toBe(24);
    expect(first.filter((r) => Number.isNaN(r.segmentation![0]!.dice))).toHaveLength(2);
    const c = await createComparison(
      'p1',
      {
        ...comparisonOf(first),
        models: [
          { id: 'Alpha@imported', name: 'Alpha' },
          { id: 'Beta@imported', name: 'Beta' },
        ],
        cases: 12,
      },
      { store: memoryKV() }
    );
    // The same file imported again (same names, same cases) is kept apart.
    const again = imported(rows);
    const bound = boundResults(c, mergedById(first, again));
    expect(bound.changed).toBe(false);
    expect(bound.records.map((r) => r.id)).toEqual(first.map((r) => r.id));
    // The verdict still reads, leaving out the cases missing a Dice.
    expect(pairedAtDefaults(bound.records)?.names).toEqual({ a: 'Alpha', b: 'Beta' });
  });

  it('ids carry the import, so the same row from two imports differs', async () => {
    const [row] = await exampleRows();
    const [a] = imported([row!]);
    const [b] = imported([row!]);
    expect(a!.id).toMatch(/^imported:nnUNet-3d:case001:[0-9a-f]{8}$/);
    expect(a!.id).not.toBe(b!.id);
  });
});

describe('batch runs', () => {
  const model = { name: 'nnUNet-3d', version: '1.0' };

  it('two runs of the same pair stay separate', () => {
    expect(batchRecordId(model, 'case001', 'wasm', 'run1')).not.toBe(batchRecordId(model, 'case001', 'wasm', 'run2'));
  });

  it('the same model at two versions stays separate', () => {
    expect(batchRecordId(model, 'case001', 'wasm', 'run1')).not.toBe(
      batchRecordId({ ...model, version: '1.1' }, 'case001', 'wasm', 'run1')
    );
    expect(batchRecordId(model, 'case001', 'wasm', 'run1')).toBe('batch:nnUNet-3d@1.0:case001:wasm:run1');
  });
});

describe('results stored before ids were unique', () => {
  it('are all kept: a later duplicate gets an id of its own, the same on every read', async () => {
    const rows = await exampleRows();
    // Two imports under the old id, `imported:<model>:<case>`.
    const legacy = (recs: BenchmarkRecord[]) =>
      recs.map((r) => ({ ...r, id: `imported:${r.model.name}:${r.case.caseId}` }));
    const first = legacy(imported(rows));
    const second = legacy(imported(swapped(rows)));
    const file = serializeNdjson([...first, ...second]);

    const read = parseNdjson(file);
    expect(read).toHaveLength(96);
    expect(new Set(read.map((r) => r.id)).size).toBe(96);
    const ids = (recs: readonly BenchmarkRecord[]) => recs.map((r) => r.id);
    expect(ids(read.slice(0, 48))).toEqual(ids(first));
    expect(read[48]!.id).toBe(`${second[0]!.id}~2`);
    // Stable: a second read (or the rewritten file) gives the same ids.
    expect(ids(parseNdjson(file))).toEqual(ids(read));
    expect(ids(parseNdjson(serializeNdjson(read)))).toEqual(ids(read));

    // A comparison of the first import binds the first 48, not the second's scores.
    const c = await createComparison('p1', comparisonOf(first), { store: memoryKV() });
    const bound = boundResults(c, read);
    expect(bound.changed).toBe(false);
    expect(ids(bound.records)).toEqual(ids(first));
    expect(bound.records.map((r) => r.model.name)).toEqual(first.map((r) => r.model.name));
  });

  it('never reuses an id already taken', () => {
    const r = imported([{ caseId: 'c1', model: 'm', dice: 0.5 }], 'x')[0]!;
    const ids = withUniqueIds([r, { ...r, id: `${r.id}~2` }, r]).map((x) => x.id);
    expect(ids).toEqual([r.id, `${r.id}~2`, `${r.id}~3`]);
  });
});

describe('a saved comparison whose results changed', () => {
  it('says so when some of its results are gone, and reads as cleared when all are', async () => {
    const first = imported(await exampleRows());
    const c = await createComparison('p1', comparisonOf(first), { store: memoryKV() });
    expect(boundResults(c, first.slice(2)).changed).toBe(true);
    expect(boundResults(c, [])).toEqual({ records: [], all: [], setAside: 0, changed: false });
    // Clearing the Leaderboard counts the comparisons that use its results.
    expect(comparisonsUsing([c], first)).toEqual([c]);
    expect(comparisonsUsing([c], imported(await exampleRows()))).toEqual([]);
  });
});

// ------------------------------------------------------------ the example, against a fake OPFS

function fakeOpfs() {
  const files = new Map<string, string>();
  const dir = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
        files.set(name, '');
      }
      return {
        async getFile() {
          return new Blob([files.get(name)!]);
        },
        async createWritable() {
          const parts: BlobPart[] = [];
          return {
            async write(b: BlobPart) {
              parts.push(b);
            },
            async close() {
              files.set(name, await new Blob(parts).text());
            },
          };
        },
      };
    },
  };
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useBenchmarkStore.getState().setRecords([]);
});

describe('the example results', () => {
  it('are added once, however often the example is loaded', async () => {
    fakeOpfs();
    vi.stubGlobal('__APP_VERSION__', 'test');
    useBenchmarkStore.getState().setCurrentProfile('ex');
    const first = await addExampleResults('ex');
    const again = await addExampleResults('ex');
    const stored = await listRecords('ex');
    expect(stored).toHaveLength(48);
    expect(stored[0]!.id).toMatch(/:example$/);
    expect(stored[0]!.importId).toBe('example');
    // Both loads point step 2 at the one stored copy.
    expect(first.dataset).toBe('import:example');
    // New comparison knows the example is already set up by this key (#270).
    expect(first.dataset).toBe(EXAMPLE_RESULT_SET);
    expect(again.dataset).toBe(first.dataset);
  });
});

describe('the example set’s results', () => {
  it('score the two example models on the example set’s one case, and are added once', async () => {
    fakeOpfs();
    vi.stubGlobal('__APP_VERSION__', 'test');
    useBenchmarkStore.getState().setCurrentProfile('ct');
    const first = await addExampleDatasetResults('ct');
    await addExampleDatasetResults('ct');
    const stored = await listRecords('ct');
    expect(stored.map((r) => [r.model.name, r.case.caseId])).toEqual([
      ['nnUNet-3d', EXAMPLE_DATASET_CASE],
      ['UNet-baseline', EXAMPLE_DATASET_CASE],
    ]);
    expect(first.dataset).toBe('import:example-ct');
  });
});
