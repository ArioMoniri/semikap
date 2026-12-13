import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATASETS, ndjson, realRecords } from './fixtures/real-benchmark-records';
import { planImport, readRecordFile } from '../src/lib/benchmark/record-import';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// The record files Evaluate › Many models is tested with end to end (e2e/many-models.spec.ts)
// are scored here, on the real chest CT (examples/real/chest_ct.nii.gz), by the app's own
// scorer, and written in the two shapes 0.16.2 wrote: its NDJSON store and its "Export JSON"
// array. A third file mixes in what a damaged or foreign file holds. Set
// UPDATE_FIXTURES=1 to rewrite the files after a change to the scorer.

const DIR = join('e2e', 'fixtures', 'many-models');

function expected(records: BenchmarkRecord[]): Record<string, string> {
  const upper = records.filter((r) => r.datasetName === DATASETS[0]);
  const lower = records.filter((r) => r.datasetName === DATASETS[1]);
  const newer = { ...upper[0]!, id: 'from-a-newer-version', schema: 'tamias.benchmark.v2' };
  return {
    'upper.ndjson': ndjson(upper),
    'lower.json': JSON.stringify(lower, null, 2),
    // Two results already in upper.ndjson, a line cut short, a record of a newer schema, a blank line.
    'damaged.ndjson': [JSON.stringify(upper[0]), JSON.stringify(upper[1]), JSON.stringify(upper[2]).slice(0, 120), JSON.stringify(newer), ''].join('\n'),
  };
}

describe('real-image record fixtures', () => {
  const records = realRecords();
  const files = expected(records);

  it('are the scorer’s results on the real CT, unchanged', () => {
    if (process.env.UPDATE_FIXTURES === '1' || !existsSync(DIR)) {
      mkdirSync(DIR, { recursive: true });
      for (const [name, text] of Object.entries(files)) writeFileSync(join(DIR, name), text);
    }
    for (const [name, text] of Object.entries(files)) expect(readFileSync(join(DIR, name), 'utf8'), name).toBe(text);
  });

  it('hold four models on twenty slabs, ten per half of the image, with real surface distances', () => {
    expect(records).toHaveLength(80);
    expect(new Set(records.map((r) => r.model.name)).size).toBe(4);
    for (const ds of DATASETS) expect(new Set(records.filter((r) => r.datasetName === ds).map((r) => r.case.caseId)).size).toBe(10);
    const soft = records.flatMap((r) => r.segmentation!.filter((s) => s.label === 1));
    expect(soft.every((s) => s.refVoxels > 1000 && s.dice > 0.3 && s.dice < 1)).toBe(true);
    expect(soft.every((s) => Number.isFinite(s.hd95Mm) && s.hd95Mm > 0)).toBe(true);
    // Moving the band further from the reference costs overlap: +5 HU beats -30 HU on every slab.
    const dice = (name: string, caseId: string) => records.find((r) => r.model.name === name && r.case.caseId === caseId)!.segmentation![0]!.dice;
    for (const c of new Set(records.map((r) => r.case.caseId))) expect(dice('Band shift +5 HU', c)).toBeGreaterThan(dice('Band shift -30 HU', c));
    expect(JSON.stringify(records)).not.toMatch(/patient/i);
  });

  it('import as 0.16.2 wrote them: three files, duplicates and damage counted, nothing lost', () => {
    const read = ['upper.ndjson', 'lower.json', 'damaged.ndjson'].map((f) => readRecordFile(files[f]!));
    const plan = planImport([], read, { profileId: 'me', newImportId: () => 'imp' });
    expect(plan.added).toHaveLength(80);
    expect(plan.files.map((f) => [f.added, f.duplicates, f.malformed.length, f.newerSchema])).toEqual([
      [40, 0, 0, 0],
      [40, 0, 0, 0],
      [0, 2, 1, 1],
    ]);
    // What was read is what was scored (NaN, if any, stored as null).
    expect(plan.added.map(({ profileId: _p, importId: _i, ...r }) => r)).toEqual(JSON.parse(JSON.stringify(records.map(({ profileId: _p, ...r }) => r))));
  });
});
