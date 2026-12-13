/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * "Labels in this set" (#134), rendered on the server from plain records.
 * The records are made up and tiny on purpose, so each figure can be checked
 * by hand (and, for the cost test, large on purpose); e2e/label-insights.spec.ts
 * renders the same section in the app from records whose volumes come from
 * masks of a real CT.
 */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LabelInsights } from '../src/components/evaluate/LabelInsights';
import {
  BIN_ABOVE,
  GRID_MAX_LABELS,
  REFERENCE,
  formatSize,
  labelSummary,
  namerFromLists,
  summaryLine,
  summaryTable,
} from '../src/lib/insights/label-stats';
import { tableToCsv } from '../src/lib/plots/export';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

function seg(label: number, vox: number | undefined, ml?: number): SegMetrics {
  return {
    label,
    dice: 0.8,
    iou: 0.7,
    precision: 0.8,
    recall: 0.8,
    f1: 0.8,
    tp: 1,
    fp: 0,
    fn: 0,
    ...(vox !== undefined ? { refVoxels: vox, predVoxels: vox * 2 } : {}),
    volumeDiffMl: 0,
    ...(ml !== undefined ? { refVolumeMl: ml, predVolumeMl: ml * 2 } : {}),
    volumetricSimilarity: 1,
    hd95Mm: 1,
    assdMm: 1,
  } as SegMetrics;
}

function rec(
  caseId: string,
  labels: Array<[number, number | undefined, number?]>,
  task: BenchmarkRecord['task'] = 'segmentation',
  more: Partial<BenchmarkRecord> = {}
): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${caseId}-${task}-${more.datasetName ?? ''}`,
    profileId: 'p',
    datasetName: 'set.csv',
    task,
    model: { name: 'Alpha', version: '1', sha256: '' },
    case: { caseId, imageName: caseId },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    ...(task === 'segmentation' ? { segmentation: labels.map(([l, v, m]) => seg(l, v, m)) } : {}),
    createdAt: '2026-12-13T00:00:00Z',
    appVersion: 'test',
    ...more,
  };
}

const html = (records: BenchmarkRecord[], open = true, id: 'analysis' | 'comparison' = 'comparison') =>
  renderToStaticMarkup(<LabelInsights records={records} id={id} defaultOpen={open} />);

// Label 1 in all five cases (2, 4, 6, 8, 100 mL; 100 is beyond Q3 + 1.5 × IQR = 14 and above twice the median), label 2 in two.
const FIVE = [
  rec('c1', [
    [1, 20, 2],
    [2, 50, 5],
  ]),
  rec('c2', [
    [1, 40, 4],
    [2, 70, 7],
  ]),
  rec('c3', [
    [1, 60, 6],
    [2, 0, 0],
  ]),
  rec('c4', [
    [1, 80, 8],
    [2, 0, 0],
  ]),
  rec('c5', [
    [1, 1000, 100],
    [2, 0, 0],
  ]),
];

/** Label 1 in `n` cases of 1, 2, … mL. */
const upTo = (n: number) => Array.from({ length: n }, (_, i) => rec(`c${i + 1}`, [[1, (i + 1) * 10, i + 1]]));

describe('LabelInsights', () => {
  it('is closed by default with a one-line summary', () => {
    const out = html(FIVE, false);
    expect(out).toContain('Labels in this set');
    expect(out).toContain('2 labels; Label 2 is in 2 of 5 cases; 1 outlier case');
    expect(out).not.toContain('<table');
  });

  it('L7: each mount has its own id', () => {
    expect(html(FIVE, false, 'analysis')).toContain('data-testid="label-insights-analysis"');
    expect(html(FIVE, false, 'comparison')).toContain('data-testid="label-insights-comparison"');
    expect(html(FIVE, false)).not.toContain('data-testid="label-insights"');
  });

  it('L8: when every label is in every case, the summary says so', () => {
    const all = upTo(7).map((r) => ({ ...r, segmentation: [...r.segmentation!, seg(2, 5, 0.5)] }));
    expect(html(all, false)).toContain('2 labels; every label is in all 7 cases; 0 outlier cases');
    expect(html(upTo(7), false)).toContain('1 label; it is in all 7 cases');
  });

  it('shows the empty state when there are no segmentation results', () => {
    const out = html([rec('c1', [], 'classification')]);
    expect(out).toContain('These results have no segmentation scores. Label statistics need per-label volumes.');
    expect(summaryLine(labelSummary([], REFERENCE))).toBe('No segmentation results');
  });

  it('lists one row per label, names outliers in text and draws them as hollow rings', () => {
    const out = html(FIVE);
    expect(out).toContain('5 of 5 (100%)');
    expect(out).toContain('2 of 5 (40%)');
    expect(out).toContain('6.00 mL');
    expect(out.match(/data-kind="ring"/g)).toHaveLength(1);
  });

  it('M1: below 10 cases there is no 10th to 90th percentile, and no bar', () => {
    const out = html(FIVE);
    expect(out).not.toContain('2.80 to 63.2 mL');
    expect(out).toMatch(/<td[^>]*>–<\/td>/);
    expect(out).toContain('the 10th to 90th percentile is shown from 10 cases');
    expect(out).not.toContain('10th to 90th percentile</text>');
    // From 10 cases: 1..12 mL, p10 2.1, p90 10.9.
    const twelve = html(upTo(12));
    expect(twelve).toContain('2.10 to 10.9 mL');
    expect(twelve).toContain('10th to 90th percentile</text>');
  });

  it('M2: the outlier text describes the rule, both conditions in one sentence', () => {
    expect(html(FIVE)).toContain(
      'Outside 1.5 × IQR of the label’s volumes and outside half to twice its median: Label 1: c5 (100 mL).'
    );
    expect(html(FIVE)).toContain('interpolate between ranks (numpy’s default)');
    // Beyond the fences but within twice the median: not flagged.
    const tight = [...Array.from({ length: 9 }, (_, i) => rec(`t${i}`, [[1, 100, 10]])), rec('t9', [[1, 140, 14]])];
    expect(html(tight)).toContain('No case is outside 1.5 × IQR of the label’s volumes and outside half to twice its median');
    expect(html(tight)).not.toContain('Check these cases');
  });

  it('M3: a label with mL keeps mL; rows with voxels only are counted and left out of the sizes', () => {
    const out = html([rec('c1', [[1, 20]]), rec('c2', [[1, 30, 3]])]);
    expect(out).toContain('2 of 2 (100%)');
    expect(out).toContain('3.00 mL');
    expect(out).toContain('Label 1: 1 case with the label has no volume in mL; left out of the sizes.');
    expect(out).not.toContain('is in voxels');
    expect(out).toContain('Volume (mL), log scale');
  });

  it('M3: only a label with no mL in any row is in voxels, and says sizes may not compare', () => {
    const out = html([rec('c1', [[1, 20]]), rec('c2', [[1, 30]])]);
    expect(out).toContain(
      'Label 1 is in voxels: no case has a volume in mL. Voxel sizes may differ between cases; sizes are not comparable across cases with different spacing.'
    );
    expect(out).toContain('Volume (voxels), log scale');
  });

  it('M5: rows with no stored volume are left out of the count; all of them: "–" and one note', () => {
    const mixed = [...upTo(10), ...Array.from({ length: 10 }, (_, i) => rec(`i${i}`, [[1, undefined]]))];
    const out = html(mixed);
    expect(out).toContain('10 of 10 (100%)');
    expect(out).toContain('Label 1: 10 cases have scores but no stored volume (imported scores carry none); left out of the count and the sizes.');
    const none = html(Array.from({ length: 24 }, (_, i) => rec(`i${i}`, [[1, undefined]])));
    expect(none).not.toContain('0 of 24');
    expect(none).toContain('None of the 24 cases has a stored volume (imported scores carry none), so there are no label counts or sizes.');
    expect(none.match(/imported scores carry none/g)).toHaveLength(1);
    expect(none).toContain('Cases: those with the label, of the 24 cases with results less those with no stored volume');
  });

  it('L3: the outliers column comes right after the cases', () => {
    const heads = [...html(FIVE).matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]).slice(0, 3);
    expect(heads).toEqual(['Label', 'Cases', 'Outliers']);
  });

  it('L5: reference volumes that differ between models’ records are counted in one line', () => {
    const a = rec('c1', [[1, 20, 2]]);
    const b = { ...rec('c1', [[1, 30, 3]]), id: 'b', model: { name: 'Beta', version: '1', sha256: '' } };
    expect(html([a, b])).toContain('1 case: the models’ records give different reference volumes; the first record’s is used.');
    expect(html([a, { ...b, segmentation: a.segmentation }])).not.toContain('different reference volumes');
  });

  it('L6: names come from each record’s own label list and merge by name; the Analysis page says it pools', () => {
    const list = (id: string, labels: Array<[number, string]>) => ({
      id,
      schema: { schema: 'tamias.labelschema.v1' as const, name: id, version: '1', labels: labels.map(([value, name]) => ({ value, name, color: '#ff0000' })) },
    });
    // Two result sets whose lists number the labels the other way round.
    const namer = namerFromLists([list('one', [[1, 'Liver'], [2, 'Spleen']]), list('two', [[1, 'Spleen'], [2, 'Liver']])] as never);
    const recs = [
      rec('a1', [[1, 100, 10], [2, 10, 1]], 'segmentation', { labelListId: 'one', datasetName: 'one.csv' }),
      rec('b1', [[1, 20, 2], [2, 200, 20]], 'segmentation', { labelListId: 'two', datasetName: 'two.csv' }),
    ];
    const s = labelSummary(recs, REFERENCE, namer);
    // Liver: 10 mL (set one, value 1) and 20 mL (set two, value 2); Spleen: 1 and 2 mL.
    expect(s.labels.map((l) => [l.name, l.present, l.median])).toEqual([
      ['Liver', 2, 15],
      ['Spleen', 2, 1.5],
    ]);
    expect(summaryLine(s)).toBe('2 labels; every label is in all 2 cases; 0 outlier cases');
    expect(html(recs, true, 'analysis')).toContain('pooled over every result set on this page (labels matched by name)');
    expect(html(recs, true, 'comparison')).not.toContain('pooled over');
  });

  it('L1: the summary CSV is written with a byte-order mark', () => {
    const src = readFileSync('src/components/evaluate/LabelInsights.tsx', 'utf8');
    expect(src).toMatch(/downloadText\('labels-in-this-set\.csv', tableToCsv\(summaryTable\(s\)\), CSV_TYPE, \{ bom: true \}\)/);
  });

  it('has a table and CSV for each of the three views', () => {
    const out = html(FIVE);
    expect(out).toContain('aria-label="More for Each label"');
    expect(out).toContain('aria-label="More for Size by label"');
    expect(out).toContain('aria-label="More for Labels that occur together"');
    const lines = tableToCsv(summaryTable(labelSummary(FIVE, REFERENCE))).trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      'Label,Unit,Cases with results,Cases with no volume,Cases with a volume,Cases with the label,Share,Cases with the label but no mL,Median,10th percentile,90th percentile,Smallest,Largest,Outliers (outside 1.5 × IQR of the label’s volumes and outside half to twice its median)'
    );
    expect(lines[1]).toBe('Label 1,mL,5,0,5,5,1,0,6,,,2,100,c5');
  });

  it('the grid prints the present count on its diagonal', () => {
    const out = html(FIVE);
    expect(out).toContain('>1.00<');
    expect(out).toContain('>0.40<');
    expect(out).toMatch(/cases with this label/);
  });

  it(`more than ${GRID_MAX_LABELS} labels: the ranked pairs replace the grid`, () => {
    const many = Array.from({ length: GRID_MAX_LABELS + 1 }, (_, i) => i + 1);
    const recs = ['a', 'b', 'c'].map((c, k) =>
      rec(
        c,
        many.map((l) => [l, (l + k) % 3 === 0 ? 0 : 10 * l, l] as [number, number, number])
      )
    );
    const out = html(recs);
    expect(out).toContain('data-testid="label-pairs"');
    expect(out).toContain('13 labels are too many for a grid: the 10 strongest and 10 weakest pairs.');
    expect(out).not.toContain('cases with this label');
  });

  it(`M4: above ${BIN_ABOVE} cases the strip is binned: a bounded drawing at 25,000 cases`, () => {
    const n = 25_000;
    // Synthetic sizes for the cost bound only (no real data needed to count elements).
    const recs = Array.from({ length: n }, (_, c) =>
      rec(`c${c}`, [
        [1, 1000 + ((c * 7919) % 997), (1000 + ((c * 7919) % 997)) / 100],
        [2, c % 5 === 0 ? 50 + (c % 13) : 0, c % 5 === 0 ? (50 + (c % 13)) / 100 : 0],
        [3, c % 1000 === 0 ? 5 : 100 + (c % 7), c % 1000 === 0 ? 0.05 : (100 + (c % 7)) / 100],
      ])
    );
    html(recs); // the statistics are memoised per records array: time the drawing
    const t0 = performance.now();
    const out = html(recs);
    const ms = performance.now() - t0;
    expect(out).toContain('data-testid="label-size-bins"');
    expect(out).not.toContain('data-kind="dot"');
    expect(out.match(/<(rect|circle|path|line|text)\b/g)!.length).toBeLessThan(600);
    // Label 3's 25 small cases are outliers: 20 rings, "and 5 more".
    expect(out.match(/data-kind="ring"/g)).toHaveLength(20);
    expect(out).toContain('and 5 more');
    expect(out).toContain(`A label has more than ${BIN_ABOVE} cases, so each label is drawn as counts per bin`);
    expect(ms).toBeLessThan(1500);
    // The table behind it stays complete: in the summary, every case counts.
    expect(out).toContain('25000 of 25000 (100%)'.replace('25000 of 25000', `${n} of ${n}`));
  });

  it('formats volumes', () => {
    expect(formatSize(1234.4, 'voxels')).toBe('1,234');
    expect(formatSize(123.4, 'mL')).toBe('123');
    expect(formatSize(12.34, 'mL')).toBe('12.3');
    expect(formatSize(1.234, 'mL')).toBe('1.23');
    expect(formatSize(0.008664, 'mL')).toBe('0.00866');
    expect(formatSize(Number.NaN, 'mL')).toBe('–');
  });
});
