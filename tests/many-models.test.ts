import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { allFigures, datasetDetails, exportRecords, exportView, manuscriptFigures, manyModelsView, type FigureSpec } from '../src/lib/benchmark/many-models';
import { readRecordFile } from '../src/lib/benchmark/record-import';
import { friedmanOmnibus, nemenyiCriticalDifference, pairwiseWilcoxonHolm } from '../src/lib/stats/multi-model';
import { crossDatasetSummary, recordsToMatrix } from '../src/lib/benchmark/compare';
import { projectStructure as projectStructureFor, volumeAgreementRows } from '../src/lib/benchmark/report-tables';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

// Evaluate › Many models: the figures and tables, worked out from records scored on the real
// chest CT (e2e/fixtures/many-models, written by tests/real-benchmark-records.test.ts), and what
// an export of them holds. The last block uses a few made-up records for the parts the CT
// records do not exercise (post-processing, lesions, tumour inclusion).

const read = (f: string) => readRecordFile(readFileSync(`e2e/fixtures/many-models/${f}`, 'utf8')).records;
const REAL = [...read('upper.ndjson'), ...read('lower.json')];
const SOFT = 'none|name:soft tissue';

const kinds = (figs: readonly FigureSpec[]) => figs.map((f) => f.kind);

describe('manyModelsView on the real CT records', () => {
  const view = manyModelsView(REAL, { metric: 'dice' });

  it('offers the structures the records name, and starts on the first', () => {
    expect(view.structures.map((s) => s.name)).toEqual(['bone', 'soft_tissue']);
    const soft = manyModelsView(REAL, { structure: SOFT, metric: 'dice' });
    expect(soft.structure).toBe(SOFT);
    expect(view.structure).toBe(view.structures[0]!.id);
  });

  const soft = manyModelsView(REAL, { structure: SOFT, metric: 'dice' });

  it('one block per dataset: four models on ten slabs, in rank order, with the omnibus test in words', () => {
    expect(soft.datasets.map((d) => [d.dataset, d.ok, d.models.length, d.cases])).toEqual([
      ['chest-ct-lower', true, 4, 10],
      ['chest-ct-upper', true, 4, 10],
    ]);
    const d = soft.datasets[1]!;
    const m = recordsToMatrix(projectStructureFor(REAL, SOFT), { dataset: 'chest-ct-upper', label: 1, metric: 'dice' });
    const om = friedmanOmnibus(m.values, true);
    expect(om.rejects).toBe(true);
    expect(d.verdict).toMatch(/^The 4 models differ \(Friedman test, .*p < 0\.001\)\.$/);
    expect(d.rows.map((r) => r.label)).toEqual(['Band shift +5 HU', 'Band shift -10 HU', 'Band shift +20 HU', 'Band shift -30 HU']);
    expect(d.rows[0]!.meanRank).toBe(1);
    expect(d.rows[0]!.n).toBe(10);
  });

  it('the ranks figure: mean ranks, the Nemenyi critical difference and the groups it joins', () => {
    const fig = soft.datasets[1]!.figures.find((f) => f.kind === 'ranks')!;
    if (fig.kind !== 'ranks') throw new Error('kind');
    expect(fig.models.map((m) => m.rank)).toEqual([1, 2, 3, 4]);
    expect(fig.cd).toBeCloseTo(nemenyiCriticalDifference(4, 10), 12);
    // Ranks 1..4 and a CD of about 1.48: each model is joined only to its neighbour.
    expect(fig.cliques).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
    expect(fig.table.rows).toHaveLength(4);
    expect(fig.id).toBe('ranks_chest-ct-upper_soft_tissue_dice');
  });

  it('the per-case figure: one row per model, one dot per slab', () => {
    const fig = soft.datasets[1]!.figures.find((f) => f.kind === 'dots')!;
    if (fig.kind !== 'dots') throw new Error('kind');
    expect(fig.rows.map((r) => r.points.length)).toEqual([10, 10, 10, 10]);
    expect(fig.rows[0]!.points.map((p) => p.label)).toContain('slab-01');
    expect(fig.table.rows).toHaveLength(40);
  });

  it('details: bootstrap ranks, Holm-corrected pairs and the power curve', () => {
    const det = datasetDetails(REAL, { structure: SOFT, metric: 'dice' }, 'chest-ct-upper');
    expect(kinds(det)).toEqual(['dots', 'heat', 'line']);
    const heat = det[1]!;
    if (heat.kind !== 'heat') throw new Error('kind');
    const m = recordsToMatrix(projectStructureFor(REAL, SOFT), { dataset: 'chest-ct-upper', label: 1, metric: 'dice' });
    const pw = pairwiseWilcoxonHolm(m.values, m.models);
    const order = heat.data.rows;
    const at = (a: string, b: string) => heat.data.values[order.indexOf(a)]![order.indexOf(b)];
    for (const p of pw) {
      const [a, b] = [p.a.replace(/@1$/, ''), p.b.replace(/@1$/, '')];
      expect(at(a, b)).toBeCloseTo(p.pHolm, 12);
      expect(at(b, a)).toBeCloseTo(p.pHolm, 12);
    }
    expect(heat.data.plain?.length).toBe(4);
  });

  it('across datasets: each model on both halves, with the Mann-Whitney p of the statistics module', () => {
    expect(soft.across).toHaveLength(1);
    const fig = soft.across[0]!;
    if (fig.kind !== 'dots') throw new Error('kind');
    expect(fig.rows).toHaveLength(8);
    const rows = crossDatasetSummary(projectStructureFor(REAL, SOFT), { label: 1, metric: 'dice', datasets: ['chest-ct-lower', 'chest-ct-upper'] });
    const pCol = fig.table.columns.findIndex((c) => c.label === 'Mann-Whitney p');
    for (const r of rows) {
      const line = fig.table.rows.find((t) => t[0] === r.model.replace(/@1$/, ''))!;
      expect(line[pCol]).toBeCloseTo(r.pValue, 12);
    }
  });

  it('HD95 ranks the smallest distance first', () => {
    const hd = manyModelsView(REAL, { structure: SOFT, metric: 'hd95Mm' }).datasets[1]!;
    expect(hd.rows[0]!.label).toBe('Band shift +5 HU');
    expect(hd.rows[0]!.median).toBeLessThan(hd.rows[3]!.median);
  });

  it('a dataset with one model says what it needs instead of testing', () => {
    const one = REAL.filter((r) => r.model.name === 'Band shift +5 HU' || r.datasetName === 'chest-ct-lower');
    const v = manyModelsView(one, { structure: SOFT, metric: 'dice' });
    expect(v.datasets.find((d) => d.dataset === 'chest-ct-upper')).toMatchObject({ ok: false, figures: [] });
    expect(v.datasets.find((d) => d.dataset === 'chest-ct-upper')!.note).toBe('Needs two or more models scored on the same cases (1 model, 10 cases).');
  });

  it('manuscript figures: volume agreement, run time and a case covariate', () => {
    const figs = manuscriptFigures(REAL, { structure: SOFT, metric: 'dice' });
    const ids = figs.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['volume-agreement_chest-ct-upper_soft_tissue', 'runtime', 'covariate_refml_soft_tissue_dice']));
    const va = figs.find((f) => f.id === 'volume-agreement_chest-ct-upper_soft_tissue')!;
    if (va.kind !== 'dots') throw new Error('kind');
    const rows = volumeAgreementRows(projectStructureFor(REAL, SOFT)).filter((r) => r.dataset === 'chest-ct-upper');
    for (const r of rows) {
      const row = va.rows.find((x) => x.label === r.model.replace(/@1$/, ''))!;
      expect(row.median).toBeCloseTo(r.bias, 9);
      expect(row.spread).toEqual([r.loaLow, r.loaHigh]);
    }
  });

  it('every figure has a unique, file-name-safe id and a table behind it', () => {
    const figs = allFigures(REAL, { structure: SOFT, metric: 'dice' });
    const ids = figs.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of figs) {
      expect(f.id).toMatch(/^[a-z0-9][a-z0-9_.-]*$/);
      expect(f.table.rows.length, f.id).toBeGreaterThan(0);
      expect(f.title.length).toBeGreaterThan(0);
    }
  });
});

describe('exportRecords: what any export of the page is made from', () => {
  const SALT = 's'.repeat(64);

  it('carries no case id, dataset name, image name or path, only pseudonyms', async () => {
    const named = REAL.map((r) => ({ ...r, model: { ...r.model, name: r.model.name.replace('Band', '/Users/jdoe/models/Band') } }));
    const safe = await exportRecords(named, SALT);
    const figs = allFigures(safe, { metric: 'dice' });
    const text = JSON.stringify(figs);
    for (const leak of ['slab-', 'chest-ct-upper', 'chest-ct-lower', 'chest_ct', 'jdoe', '/Users/']) expect(text, leak).not.toContain(leak);
    expect(figs.some((f) => f.id.includes('dataset-'))).toBe(true);
    for (const f of figs) expect(f.id).not.toMatch(/slab|chest/);
  });

  it('keeps two models apart when their masked names coincide', async () => {
    const a = REAL.filter((r) => r.datasetName === 'chest-ct-upper' && r.model.name === 'Band shift +5 HU');
    const b = REAL.filter((r) => r.datasetName === 'chest-ct-upper' && r.model.name === 'Band shift -30 HU');
    const two = [...a.map((r) => ({ ...r, model: { ...r.model, name: '/home/a/model.onnx' } })), ...b.map((r) => ({ ...r, model: { ...r.model, name: '/home/b/model.onnx' } }))];
    const safe = await exportRecords(two, SALT);
    expect(new Set(safe.map((r) => r.model.name))).toEqual(new Set(['<path> (1)', '<path> (2)']));
    const v = manyModelsView(safe, { metric: 'dice' });
    expect(v.datasets[0]!.models).toHaveLength(2);
  });

  it('finds the export figure that stands for each figure on the page', async () => {
    const q = { metric: 'dice' as const, structure: SOFT };
    const onPage = allFigures(REAL, q);
    const ex = await exportView(REAL, SALT, q);
    expect(ex.figures).toHaveLength(onPage.length);
    const found = onPage.map((f) => ex.find(f));
    expect(found.every(Boolean)).toBe(true);
    expect(new Set(found.map((f) => f!.id)).size).toBe(onPage.length);
    const ranks = onPage.find((f) => f.id === 'ranks_chest-ct-upper_soft_tissue_dice')!;
    const twin = ex.find(ranks)!;
    expect(twin.kind).toBe('ranks');
    expect(twin.id).toMatch(/^ranks_dataset-[0-9a-f]{16}_soft_tissue_dice$/);
    expect(twin.table.rows.map((r) => r[1])).toEqual(ranks.table.rows.map((r) => r[1]));
    expect(JSON.stringify(twin)).not.toContain('chest-ct');
  });

  it('is the same view for the same salt, and another for another profile', async () => {
    const one = await exportRecords(REAL.slice(0, 4), SALT);
    expect(await exportRecords(REAL.slice(0, 4), SALT)).toEqual(one);
    expect((await exportRecords(REAL.slice(0, 4), 't'.repeat(64)))[0]!.case.caseId).not.toBe(one[0]!.case.caseId);
  });
});

describe('figures the CT records do not exercise (made-up values)', () => {
  const seg = (label: number, dice: number, extra: Partial<SegMetrics> = {}): SegMetrics => ({
    label, dice, iou: dice, precision: dice, recall: dice, f1: dice, tp: 0, fp: 0, fn: 0, refVoxels: 0, predVoxels: 0,
    volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 10, assdMm: 1, ...extra,
  });
  let n = 0;
  const rec = (model: string, caseId: string, segs: SegMetrics[], extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord => ({
    schema: 'tamias.benchmark.v1', id: `r${n++}`, profileId: 'p', datasetName: 'hcc-tace-seg', task: 'segmentation',
    model: { name: model, version: '1', sha256: model }, case: { caseId, imageName: caseId },
    runtime: { provider: 'cpu', inferMs: 1000, totalMs: 1000 }, segmentation: segs, labelGroups: 'liver-tumour',
    createdAt: '', appVersion: 't', ...extra,
  });
  const recs: BenchmarkRecord[] = [];
  for (const [m, base] of [['A', 0.9], ['B', 0.95]] as const)
    for (let c = 1; c <= 5; c++) {
      recs.push(rec(m, `c${c}`, [seg(1, base - c * 0.01, { hd95Mm: c * 20 }), seg(2, 0.6)], {
        tumourInclusion: m === 'B' ? 1 : 0.2 * c,
        ...(m === 'B' ? { lesions: { minVolumeMl: 0.5, refLesions: 2, tp: 1, fn: 1, fpComponents: 0, refComponents: [{ volumeMl: 12, detected: true }, { volumeMl: 0.8, detected: false }, { volumeMl: 0.1, detected: false }] } } : {}),
      }));
      recs.push(rec(m, `c${c}`, [seg(1, base - c * 0.01 + 0.005, { hd95Mm: c * 10 })], { postprocess: ['lcc'] }));
    }
  const figs = manuscriptFigures(recs, { structure: 'groups|1', metric: 'hd95Mm' });
  const byId = (id: string) => figs.find((f) => f.id === id);

  it('post-processing: a grid of raw and post-processed medians per model', () => {
    const f = byId('postprocessing_hcc-tace-seg_whole_liver_hd95mm')!;
    if (f.kind !== 'heat') throw new Error('kind');
    expect(f.data.columns).toEqual(['raw', 'lcc']);
    expect(f.data.values).toEqual([
      [60, 30],
      [60, 30],
    ]);
  });

  it('lesion detection: every reference lesion, missed ones as rings, unscored ones left out of the count', () => {
    const f = byId('lesion-detection_hcc-tace-seg')!;
    if (f.kind !== 'dots') throw new Error('kind');
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]!.points).toHaveLength(15);
    expect(f.rows[0]!.points.filter((p) => p.outlier)).toHaveLength(10);
    expect(f.caption).toMatch(/5 of 10 scored lesions found/);
  });

  it('tumour inclusion against whole-liver Dice', () => {
    const f = byId('tumour-inclusion_hcc-tace-seg')!;
    if (f.kind !== 'scatter') throw new Error('kind');
    expect(f.points).toHaveLength(10);
  });
});

describe('edge cases of the page (made-up values)', () => {
  const seg = (label: number, dice: number): SegMetrics => ({
    label, dice, iou: dice, precision: dice, recall: dice, f1: dice, tp: 0, fp: 0, fn: 0, refVoxels: 0, predVoxels: 0,
    volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 10, assdMm: 1,
  });
  let n = 0;
  const rec = (model: string, caseId: string, dice: number, extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord => ({
    schema: 'tamias.benchmark.v1', id: `e${n++}`, profileId: 'p', datasetName: 'dsA', task: 'segmentation',
    model: { name: model, version: '1', sha256: model }, case: { caseId, imageName: caseId },
    runtime: { provider: 'cpu', inferMs: 1000, totalMs: 1000 }, segmentation: [seg(1, dice)], labelNames: { 1: 'liver' },
    createdAt: '', appVersion: 't', ...extra,
  });
  const SALT = 's'.repeat(64);

  it('finds the export copy of every figure of a post-processed dataset', async () => {
    const recs: BenchmarkRecord[] = [];
    for (const ds of ['dsA', 'dsB'])
      for (const [m, b] of [['A', 0.9], ['B', 0.8], ['C', 0.7]] as const)
        for (let c = 0; c < 6; c++) {
          recs.push(rec(m, `case${c}`, b - c * 0.01, { datasetName: ds }));
          recs.push(rec(m, `case${c}`, b - c * 0.01 + 0.003, { datasetName: ds, postprocess: ['lcc'] }));
        }
    const q = { metric: 'dice' as const };
    const page = allFigures(recs, q);
    expect(page.some((f) => f.datasets.some((d) => d.endsWith('[lcc]')))).toBe(true);
    const ex = await exportView(recs, SALT, q);
    expect(page.filter((f) => !ex.find(f)).map((f) => f.id)).toEqual([]);
    expect(JSON.stringify(ex.figures)).not.toMatch(/dsA|dsB/);
  });

  it('a dataset where the models do not differ: no groups, and says why', () => {
    // Each case ranks the three models in turn, so every mean rank is 2.
    const recs = [0, 1, 2, 3, 4, 5].flatMap((c) =>
      ['A', 'B', 'C'].map((m, j) => rec(m, `case${c}`, 0.7 + 0.1 * ((j + c) % 3)))
    );
    const d = manyModelsView(recs, { metric: 'dice' }).datasets[0]!;
    expect(d.ok).toBe(true);
    expect(d.verdict).toMatch(/^No clear difference between the 3 models \(Friedman test, /);
    const ranks = d.figures.find((f) => f.kind === 'ranks')!;
    if (ranks.kind !== 'ranks') throw new Error('kind');
    expect(ranks.applied).toBe(false);
    expect(ranks.cliques).toEqual([]);
    expect(ranks.caption).toMatch(/the Friedman test found no difference, so the Nemenyi test is not applied/);
  });

  it('a model without a single value is left out, not every case', () => {
    const recs = [0, 1, 2, 3, 4].flatMap((c) => [
      rec('A', `case${c}`, 0.9 - c * 0.01),
      rec('B', `case${c}`, 0.8 - c * 0.01),
      rec('C', `case${c}`, 0.85 - c * 0.02),
      rec('Empty', `case${c}`, NaN),
    ]);
    const d = manyModelsView(recs, { metric: 'dice' }).datasets[0]!;
    expect(d.ok).toBe(true);
    expect(d.cases).toBe(5);
    expect(d.models).toEqual(['A', 'C', 'B']);
    expect(d.note).toBe('Empty has no Dice values and is left out.');
  });

  it('a stored record the page cannot read is left out and counted, not a crash', async () => {
    const good = [0, 1, 2].flatMap((c) => [rec('A', `case${c}`, 0.9 - c * 0.01), rec('B', `case${c}`, 0.8 - c * 0.01)]);
    const broken = [
      { ...rec('A', 'case9', 0.5), segmentation: [null] },
      { ...rec('B', 'case9', 0.5), postprocess: 'lcc' },
      { ...rec('B', 'case8', 0.5), labelNames: { 1: 5 } },
    ] as unknown as BenchmarkRecord[];
    const all = [...good, ...broken];
    const q = { metric: 'dice' as const };
    const v = manyModelsView(all, q);
    expect(v.unreadable).toBe(3);
    expect(v.datasets[0]!.cases).toBe(3);
    expect(() => allFigures(all, q)).not.toThrow();
    expect(() => manuscriptFigures(all, q)).not.toThrow();
    expect(() => datasetDetails(all, q, 'dsA')).not.toThrow();
    await expect(exportView(all, SALT, q)).resolves.toBeTruthy();
  });

  it('two models on one shared case are not ranked', () => {
    const recs = [rec('A', 'case0', 0.9), rec('B', 'case0', 0.8), rec('A', 'case1', 0.7)];
    const d = manyModelsView(recs, { metric: 'dice' }).datasets[0]!;
    expect(d.ok).toBe(false);
    expect(d.note).toBe('Needs two or more models scored on the same cases (2 models, 1 case).');
    expect(d.figures).toEqual([]);
  });

  it('case attributes it does not know are never a figure, on the page or in an export', async () => {
    const recs = [0, 1, 2, 3, 4, 5].flatMap((c) =>
      ['A', 'B'].map((m, j) =>
        rec(m, `case${c}`, 0.8 + 0.01 * c - 0.05 * j, {
          case: { caseId: `case${c}`, imageName: `case${c}`, meta: { sliceThicknessMm: 1 + (c % 3), accessionNumber: `ACC-${c}` } as never },
        })
      )
    );
    const q = { metric: 'dice' as const };
    const page = JSON.stringify(manuscriptFigures(recs, q));
    expect(page).toContain('Slice thickness');
    for (const text of [page, JSON.stringify((await exportView(recs, SALT, q)).figures)]) {
      expect(text).not.toContain('accessionNumber');
      expect(text).not.toContain('ACC-');
    }
  });
});
