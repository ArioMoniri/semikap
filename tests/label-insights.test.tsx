/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * "Labels in this set" (#134), rendered on the server from plain records.
 * The records are made up and tiny on purpose, so each figure can be checked
 * by hand; e2e/label-insights.spec.ts renders the same section in the app from
 * records whose volumes come from masks of a real CT.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  GRID_MAX_LABELS,
  LabelInsights,
  formatSize,
  summaryLine,
  summaryTable,
} from '../src/components/evaluate/LabelInsights';
import {
  GRID_MAX_LABELS,
  REFERENCE,
  formatSize,
  labelSummary,
  summaryLine,
  summaryTable,
} from '../src/lib/insights/label-stats';
import { tableToCsv } from '../src/lib/plots/export';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

function seg(label: number, vox: number, ml?: number): SegMetrics {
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
    refVoxels: vox,
    predVoxels: vox * 2,
    volumeDiffMl: 0,
    ...(ml !== undefined ? { refVolumeMl: ml, predVolumeMl: ml * 2 } : {}),
    volumetricSimilarity: 1,
    hd95Mm: 1,
    assdMm: 1,
  };
}

function rec(
  caseId: string,
  labels: Array<[number, number, number?]>,
  task: BenchmarkRecord['task'] = 'segmentation'
): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${caseId}-${task}`,
    profileId: 'p',
    datasetName: 'set.csv',
    task,
    model: { name: 'Alpha', version: '1', sha256: '' },
    case: { caseId, imageName: caseId },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    ...(task === 'segmentation' ? { segmentation: labels.map(([l, v, m]) => seg(l, v, m)) } : {}),
    createdAt: '2026-12-13T00:00:00Z',
    appVersion: 'test',
  };
}

const html = (records: BenchmarkRecord[], open = true) =>
  renderToStaticMarkup(<LabelInsights records={records} defaultOpen={open} />);

// Label 1 in all five cases (2, 4, 6, 8, 100 mL; 100 is beyond Q3 + 1.5 × IQR = 14), label 2 in two.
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

describe('LabelInsights', () => {
  it('is closed by default with a one-line summary', () => {
    const out = html(FIVE, false);
    expect(out).toContain('Labels in this set');
    expect(out).toContain('2 labels; Label 2 is in 2 of 5 cases; 1 outlier case');
    expect(out).not.toContain('<table');
  });

  it('shows the empty state when there are no segmentation results', () => {
    const out = html([rec('c1', [], 'classification')]);
    expect(out).toContain(
      'These results have no segmentation scores. Label statistics need per-label volumes.'
    );
    expect(summaryLine(labelSummary([], REFERENCE), String)).toBe('No segmentation results');
  });

  it('lists one row per label, names outliers in text and draws them as hollow rings', () => {
    const out = html(FIVE);
    expect(out.match(/<tr class="border-b/g)?.length).toBeGreaterThanOrEqual(2);
    expect(out).toContain('5 of 5 (100%)');
    expect(out).toContain('2 of 5 (40%)');
    // Median 6 mL; 10th to 90th percentile 2.8 to 63.2 mL (hand-worked in tests/label-stats.test.ts).
    expect(out).toContain('6.00 mL');
    expect(out).toContain('2.80 to 63.2 mL');
    expect(out).toContain(
      'Check these cases, beyond 1.5 × IQR of the label’s volumes: Label 1: c5 (100 mL).'
    );
    expect(out.match(/data-kind="ring"/g)).toHaveLength(1);
    expect(out).toContain('Outlier (beyond 1.5 × IQR)');
  });

  it('has a table and CSV for each of the three views', () => {
    const out = html(FIVE);
    // The summary's menu, then the strip's and the grid's ChartFrame menus.
    expect(out).toContain('aria-label="More for Each label"');
    expect(out).toContain('aria-label="More for Size by label"');
    expect(out).toContain('aria-label="More for Labels that occur together"');
    const csv = tableToCsv(summaryTable(labelSummary(FIVE, REFERENCE), (l) => `Label ${l}`));
    const lines = csv.trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('Label 1,mL,5,5,1,6,2.8,63.2,2,100,0,c5');
  });

  it('the grid prints the present count on its diagonal', () => {
    const out = html(FIVE);
    // Of label 2's two cases both have label 1: 1.00; of label 1's five, two have label 2: 0.40.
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
    expect(out).toContain(
      '13 labels are too many for a grid: the 10 strongest and 10 weakest pairs.'
    );
    expect(out).not.toContain('cases with this label');
  });

  it('labels without mL say so and are drawn in voxels', () => {
    const out = html([rec('c1', [[1, 20]]), rec('c2', [[1, 30, 3]])]);
    expect(out).toContain('Label 1 is in voxels: 1 case has no volume in mL.');
    expect(out).toContain('Volume (voxels), log scale');
  });

  it('formats volumes', () => {
    expect(formatSize(1234.4, 'voxels')).toBe('1,234');
    expect(formatSize(123.4, 'mL')).toBe('123');
    expect(formatSize(12.34, 'mL')).toBe('12.3');
    expect(formatSize(1.234, 'mL')).toBe('1.23');
    expect(formatSize(0.008664, 'mL')).toBe('0.00866');
  });
});
