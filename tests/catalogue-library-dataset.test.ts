/**
 * A catalogue dataset in Library (#192, S9): added in one step, nothing
 * downloaded; its cases are the catalogue's numbered ids, every one with a
 * reference; adding it again keeps the one there. A batch run's records,
 * named by those ids, are what Evaluate › New comparison › "Cases from a
 * dataset" counts for it, three models or more included.
 */
import { describe, expect, it } from 'vitest';
import { addCatalogueDataset, currentVersion, datasetFacts, listDatasets, SOURCE_LABELS } from '../src/lib/datasets/store';
import { memoryKV } from '../src/lib/state/profile-data';
import { catalogueCaseId, catalogueDataset, DATASET_CATALOGUE } from '../src/lib/catalogue/datasets';
import { chooseLibraryDataset, chooseSource, chooseType, datasetCoverage, EMPTY_DRAFT, libraryChoice, modelOptions, stepIssues, type SetupContext } from '../src/lib/benchmark/comparison-setup';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

let clock = 0;
const deps = () => ({ data: memoryKV(), legacy: null, salt: 'c'.repeat(64), now: () => new Date(Date.UTC(2026, 11, 14, 0, 0, clock++)).toISOString() });

const record = (model: string, caseId: string, runId: string): BenchmarkRecord => ({
  schema: 'tamias.benchmark.v1',
  id: `batch:${model}@1:${caseId}:wasm:${runId}`,
  profileId: 'p1',
  datasetName: 'HCC-TACE-Seg',
  task: 'segmentation',
  model: { name: model, version: '1', sha256: model.padEnd(64, '0') },
  case: { caseId, imageName: caseId, referenceName: `${caseId} reference` },
  runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
  segmentation: [{ label: 1, dice: 0.9, iou: 0.8, hd95Mm: 3, assdMm: 1, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1 } as never],
  labelGroups: 'liver-tumour',
  importId: runId,
  createdAt: '2026-12-14T00:00:00.000Z',
  appVersion: 'test',
});

describe('addCatalogueDataset', () => {
  it('adds the catalogue case list, every case with a reference, nothing about a patient', async () => {
    const d = deps();
    const ds = catalogueDataset('hcc-tace-seg')!;
    const e = await addCatalogueDataset('p1', ds, d);
    expect(e).toMatchObject({ name: 'HCC-TACE-Seg', source: 'catalogue', catalogue: 'hcc-tace-seg' });
    expect(SOURCE_LABELS.catalogue).toBe('Public dataset');
    const m = currentVersion(e).manifest;
    expect(m.task).toBe('segmentation');
    expect(m.labels).toEqual({ 1: 'liver', 2: 'liver tumour' });
    expect(m.cases.map((c) => c.caseId)).toEqual(ds.cases.map((c) => catalogueCaseId(ds, c.index)));
    expect(m.cases.every((c) => c.groundTruthAvailable && c.modality === 'CT' && c.deidentification?.status === 'de-identified')).toBe(true);
    expect(datasetFacts(e)).toMatchObject({ cases: 82, withReference: 82 });
    const text = JSON.stringify(e);
    for (const c of ds.cases) expect(text).not.toContain(c.ct.uuid);
    // Again: the one already there.
    expect((await addCatalogueDataset('p1', ds, d)).id).toBe(e.id);
    expect(await listDatasets('p1', d)).toHaveLength(1);
  });

  it('every catalogue dataset can be added', async () => {
    const d = deps();
    for (const ds of DATASET_CATALOGUE) await addCatalogueDataset('p1', ds, d);
    expect((await listDatasets('p1', d)).map((e) => e.catalogue)).toEqual(DATASET_CATALOGUE.map((x) => x.id));
  });

  it("a run's records are the comparison's results on its cases", async () => {
    const ds = catalogueDataset('hcc-tace-seg')!;
    const e = await addCatalogueDataset('p1', ds, deps());
    const choice = libraryChoice(e);
    expect(choice.kind).toBe('catalogue');
    const ids = [1, 2, 3].map((i) => catalogueCaseId(ds, i));
    const records = ['Model A', 'Model B', 'Model C'].flatMap((m) => ids.map((c) => record(m, c, 'run1')));
    const ctx: SetupContext = { records, traces: [], registry: [], files: { images: 0, masks: 0, paired: 0 }, datasets: [choice] };
    const draft = chooseLibraryDataset(chooseSource(chooseType(EMPTY_DRAFT, 'segmentation'), 'dataset'), e.id);
    expect(stepIssues('cases', draft, ctx)).toEqual([]);
    expect(datasetCoverage(draft, ctx)).toMatchObject({ cases: 82, withReference: 82 });
    expect(modelOptions(draft, ctx).map((o) => [o.name, o.cases])).toEqual([
      ['Model A', 3],
      ['Model B', 3],
      ['Model C', 3],
    ]);
  });
});
