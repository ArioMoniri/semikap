import { describe, expect, it } from 'vitest';
import { applyPostprocess, parsePostprocess, FOV_HU_THRESHOLD } from '../src/lib/metrics/postprocess';
import { segmentationMetrics, surfaceMetrics } from '../src/lib/metrics/segmentation';
import { lesionDetection, labelComponents26 } from '../src/lib/metrics/lesions';
import { intraclassCorrelation } from '../src/lib/agreement/icc';
import { wilsonInterval } from '../src/lib/benchmark/concordance';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { scoreLiverTumourCase } from '../src/lib/metrics/label-groups';
import { scoreLesions, scoreTumourInclusion } from '../src/lib/metrics/score';
import { datasetKey, recordsToMatrix } from '../src/lib/benchmark/compare';
import { buildReportFiles, volumeAgreementRows, lesionDetectionRows } from '../src/lib/benchmark/report-tables';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// Ported from the released line (v0.16.2, tests/benchmark-extensions.test.ts, commit 8cd67e2).
// Tiny made-up masks and records: expected voxels, lesions and volumes are counted by hand;
// the ICC and Wilson references are published values (sources at each test).
// Changed on purpose: volumes use the current field names (refVolumeMl / predVolumeMl), ICC(A,1)
// and the Wilson interval are the current line's implementations (../agreement/icc,
// ../benchmark/concordance), and the report is built from pseudonymised records.

type D = [number, number, number];
const SALT = 's'.repeat(64);

describe('parsePostprocess', () => {
  it('parses none / single / combined options in canonical order', () => {
    expect(parsePostprocess('none')).toEqual([]);
    expect(parsePostprocess('')).toEqual([]);
    expect(parsePostprocess('lcc')).toEqual(['lcc']);
    expect(parsePostprocess('lcc,fov')).toEqual(['fov', 'lcc']);
    expect(() => parsePostprocess('bogus')).toThrow(/postprocess/);
  });
});

describe('applyPostprocess', () => {
  const dims: D = [6, 1, 1];
  it('fov zeroes every prediction where the input CT is padding (HU <= -1500)', () => {
    const pred = new Uint8Array([1, 1, 3, 1, 2, 0]);
    const ct = new Int16Array([0, -2048, -3024, FOV_HU_THRESHOLD, -1000, 0]);
    expect(Array.from(applyPostprocess(pred, ct, dims, [1, 2], ['fov']))).toEqual([1, 0, 0, 0, 2, 0]);
  });
  it('lcc keeps the largest whole-liver component, leaving other labels untouched', () => {
    // liver 1 + tumour 2 form a 3-voxel blob; lone liver voxel at x=5; label 7 (spleen) unaffected
    const pred = new Uint8Array([1, 2, 1, 7, 0, 1]);
    expect(Array.from(applyPostprocess(pred, null, dims, [1, 2], ['lcc']))).toEqual([1, 2, 1, 7, 0, 0]);
  });
  it('fov runs before lcc and does not mutate the input', () => {
    const pred = new Uint8Array([1, 1, 0, 1, 1, 1]);
    const ct = new Int16Array([0, 0, 0, 0, -2048, 0]);
    const out = applyPostprocess(pred, ct, dims, [1], ['fov', 'lcc']);
    expect(Array.from(out)).toEqual([1, 1, 0, 0, 0, 0]);
    expect(pred[4]).toBe(1);
  });
  it('fov requires a CT on the prediction grid', () => {
    expect(() => applyPostprocess(new Uint8Array(6), new Int16Array(5), dims, [1], ['fov'])).toThrow(/CT/);
  });
});

describe('normalised surface Dice', () => {
  const dims: D = [10, 1, 1];
  it('is 1 when surfaces coincide within τ and drops when they do not', () => {
    const ref = new Uint8Array(10);
    const pred = new Uint8Array(10);
    ref.fill(1, 2, 5); // surface voxels 2,4 (3 is interior along x but border in y/z → all surface)
    pred.fill(1, 3, 6);
    const s = surfaceMetrics(ref, pred, dims, [1, 1, 1]);
    expect(s.nsd2Mm).toBe(1); // every surface voxel within 1 mm of the other surface
    const far = new Uint8Array(10);
    far.fill(1, 8, 10);
    const t = surfaceMetrics(ref, far, dims, [1, 1, 1]);
    // ref {2,3,4} → nearest 8 at 6,5,4 mm; far {8,9} → 4,5 mm: τ=5 → 2+2 of 5 within
    expect(t.nsd2Mm).toBe(0);
    expect(t.nsd5Mm).toBeCloseTo(4 / 5, 10);
  });
  it('segmentationMetrics carries NSD, and volumes in mL', () => {
    const ref = new Uint8Array(10).fill(1, 0, 4);
    const pred = new Uint8Array(10).fill(1, 0, 6);
    const m = segmentationMetrics(ref, pred, dims, [2, 1, 1], 1);
    expect(m.refVolumeMl).toBeCloseTo(0.008, 10);
    expect(m.predVolumeMl).toBeCloseTo(0.012, 10);
    expect(m.nsd5Mm).toBe(1);
    const empty = segmentationMetrics(new Uint8Array(10), new Uint8Array(10), dims, [1, 1, 1], 1);
    expect(empty.nsd2Mm).toBe(1);
    const miss = segmentationMetrics(ref, new Uint8Array(10), dims, [1, 1, 1], 1);
    expect(miss.nsd2Mm).toBe(0);
    expect(segmentationMetrics(ref, pred, dims, [1, 1, 1], 1, { surface: false }).nsd2Mm).toBeUndefined();
  });
});

describe('lesion detection', () => {
  it('26-connected components join diagonal voxels', () => {
    const m = new Uint8Array([1, 0, 0, 1]); // 2x2x1 diagonal
    const { count, sizes } = labelComponents26(m, [2, 2, 1]);
    expect(count).toBe(1);
    expect(sizes[1]).toBe(2);
  });
  it('counts detected / missed reference lesions and false-positive components ≥ min volume', () => {
    const dims: D = [12, 1, 1];
    // ref lesions: A = 0..1 (2 vox), B = 4..5, tiny C = 8 (1 vox, below min)
    const ref = new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]);
    // pred: hits A, misses B, touches tiny C, FP blob 10..11 (2 vox)
    const pred = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1]);
    // voxel = 1 mm³ → min volume 0.002 mL = 2 voxels
    const r = lesionDetection(ref, pred, dims, [1, 1, 1], 0.002);
    expect(r).toMatchObject({ minVolumeMl: 0.002, refLesions: 2, tp: 1, fn: 1, fpComponents: 1 });
    // every reference component, largest first (ties keep scan order), tiny C included
    expect(r.refComponents).toEqual([
      { volumeMl: 0.002, detected: true },
      { volumeMl: 0.002, detected: false },
      { volumeMl: 0.001, detected: true },
    ]);
  });
  it('scoreLiverTumourCase returns segmentation + lesions only for tumour models', () => {
    const dims: D = [4, 1, 1];
    const ref = new Uint8Array([1, 2, 2, 0]);
    const pred = new Uint8Array([8, 9, 9, 0]);
    const groups = [
      { id: 1, name: 'liver', refMembers: [1, 2], predMembers: [8, 9] },
      { id: 2, name: 'tumour', refMembers: [2], predMembers: [9] },
    ];
    const s = scoreLiverTumourCase(ref, pred, dims, [1, 1, 1], groups, { minLesionMl: 0 });
    for (const m of s.segmentation) expect(m.dice).toBeCloseTo(1, 6);
    expect(s.lesions).toMatchObject({ refLesions: 1, tp: 1, fn: 0, fpComponents: 0 });
    expect(scoreLiverTumourCase(ref, pred, dims, [1, 1, 1], groups.slice(0, 1)).lesions).toBeUndefined();
    // Both carry the marker the report needs before it names label 1 "whole_liver".
    expect(s.labelGroups).toBe('liver-tumour');
    expect(scoreLiverTumourCase(ref, pred, dims, [1, 1, 1], groups.slice(0, 1)).labelGroups).toBe('liver-tumour');
  });
  it('scoreLesions maps model labels and is undefined without a tumour class', () => {
    const grid = { dims: [4, 1, 1] as const, spacing: [10, 10, 10] as const }; // 1 mL voxels
    const refMask = new Uint8Array([1, 2, 0, 2]);
    const predMask = new Uint8Array([8, 9, 0, 0]);
    const inp = { refMask, refGrid: grid, predMask, predGrid: grid };
    expect(scoreLesions({ ...inp, predLabels: { 8: 'liver', 9: 'liver tumor' } })).toMatchObject({ minVolumeMl: 0.5, refLesions: 2, tp: 1, fn: 1, fpComponents: 0 });
    expect(scoreLesions({ ...inp, predLabels: { 8: 'liver' } })).toBeUndefined();
  });
});

/**
 * ICC(A,1) exactly as the released line computed it (src/lib/metrics/agreement.ts at
 * v0.16.2). Kept here only to show that the readers' ICC this port reuses gives the same
 * numbers; it is not used by the app.
 */
function releasedIccA1(x: readonly (readonly number[])[]): number {
  const n = x.length;
  const k = x[0]?.length ?? 0;
  if (n < 2 || k < 2) return NaN;
  const gm = x.flat().reduce((a, b) => a + b, 0) / (n * k);
  const rowMeans = x.map((r) => r.reduce((a, b) => a + b, 0) / k);
  const colMeans = Array.from({ length: k }, (_, j) => x.reduce((a, r) => a + r[j]!, 0) / n);
  const ssr = k * rowMeans.reduce((a, m) => a + (m - gm) ** 2, 0);
  const ssc = n * colMeans.reduce((a, m) => a + (m - gm) ** 2, 0);
  const sst = x.flat().reduce((a, v) => a + (v - gm) ** 2, 0);
  const msr = ssr / (n - 1);
  const msc = ssc / (k - 1);
  const mse = (sst - ssr - ssc) / ((n - 1) * (k - 1));
  return (msr - mse) / (msr + (k - 1) * mse + (k * (msc - mse)) / n);
}

describe('lesion matching is one-to-one, by overlap', () => {
  // Hand-drawn masks, 1 mm³ voxels, minimum lesion 0.002 mL (2 voxels). The released line counted
  // every lesion any predicted voxel touched, so one blob could detect several lesions.
  it('one predicted blob spanning two lesions detects one of them', () => {
    const ref = new Uint8Array([1, 1, 0, 1, 1, 0]);
    const pred = new Uint8Array([1, 1, 1, 1, 1, 0]);
    expect(lesionDetection(ref, pred, [6, 1, 1], [1, 1, 1], 0.002)).toMatchObject({ refLesions: 2, tp: 1, fn: 1, fpComponents: 0 });
  });
  it('a prediction covering the whole volume detects one lesion, not all', () => {
    const ref = new Uint8Array(36);
    ref[0] = ref[1] = 1;
    ref[34] = ref[35] = 1;
    expect(lesionDetection(ref, new Uint8Array(36).fill(1), [6, 6, 1], [1, 1, 1], 0.002)).toMatchObject({ refLesions: 2, tp: 1, fn: 1 });
  });
  it('matches by overlap, largest first: a blob goes to the lesion it overlaps most', () => {
    // 8 × 3 grid. L1 = x 0..2 on every row (9 voxels); L2 = x 4..7 on row 0.
    // P1 = x 2..6 on row 0 (1 voxel of L1, 3 of L2); P2 = x 0..1 on row 2 (2 voxels of L1).
    const nx = 8;
    const ref = new Uint8Array(24);
    const pred = new Uint8Array(24);
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) ref[x + nx * y] = 1;
    for (let x = 4; x < 8; x++) ref[x] = 1;
    for (let x = 2; x < 7; x++) pred[x] = 1;
    pred[0 + nx * 2] = pred[1 + nx * 2] = 1;
    // Greedy by overlap: P1–L2 (3), then P2–L1 (2). Taking the first blob found per lesion would pair P1 with L1 and miss L2.
    expect(lesionDetection(ref, pred, [8, 3, 1], [1, 1, 1], 0.002)).toMatchObject({ refLesions: 2, tp: 2, fn: 0, fpComponents: 0 });
  });
  it('maximum-cardinality matching: a greedy largest-overlap-first pick would lose a lesion', () => {
    // Second review of #196. L1 = x 0..11 (12 voxels), L2 = x 14..29 (16); P1 = x 2..25 overlaps L1 by 10 and
    // L2 by 12; P2 = x 27..29 overlaps L2 by 3. Greedy takes P1–L2 first and leaves L1 unmatched (TP 1);
    // the most pairs is P1–L1 + P2–L2 (TP 2).
    const nx = 40;
    const ref = new Uint8Array(nx).fill(1, 0, 12).fill(1, 14, 30);
    const pred = new Uint8Array(nx).fill(1, 2, 26).fill(1, 27, 30);
    expect(lesionDetection(ref, pred, [nx, 1, 1], [1, 1, 1], 1e-6)).toMatchObject({ refLesions: 2, tp: 2, fn: 0, fpComponents: 0 });
  });
  it('maximum cardinality beats a larger single overlap (fails without the pair term)', () => {
    // Third check of #196. L1 = x 0..11, L2 = x 14..37; P1 = x 2..33 overlaps L1 by 10 and L2 by 20;
    // P2 = x 35..37 overlaps L2 by 3. Largest total overlap alone picks P1–L2 (20 > 10 + 3): TP 1.
    const nx = 40;
    const ref = new Uint8Array(nx).fill(1, 0, 12).fill(1, 14, 38);
    const pred = new Uint8Array(nx).fill(1, 2, 34).fill(1, 35, 38);
    expect(lesionDetection(ref, pred, [nx, 1, 1], [1, 1, 1], 1e-6)).toMatchObject({ refLesions: 2, tp: 2, fn: 0, fpComponents: 0 });
  });
  it('among matchings with as many pairs, the largest total overlap wins, then the lower lesion number', () => {
    // P1 = x 0..9 overlaps L1 (x 0..3, 4 voxels) by 4 and L2 (x 5..9, 5 voxels) by 5: one pair either way;
    // the larger overlap (L2) is the match, so the detected lesion is the 5-voxel one.
    const a = lesionDetection(new Uint8Array(12).fill(1, 0, 4).fill(1, 5, 10), new Uint8Array(12).fill(1, 0, 10), [12, 1, 1], [1, 1, 1], 1e-6);
    expect(a.tp).toBe(1);
    expect(a.refComponents).toEqual([{ volumeMl: 0.005, detected: true }, { volumeMl: 0.004, detected: false }]);
    // Equal overlap (5 and 5): the lesion first in raster order (lower x) is matched.
    const b = lesionDetection(new Uint8Array(12).fill(1, 0, 5).fill(1, 6, 11), new Uint8Array(12).fill(1, 0, 11), [12, 1, 1], [1, 1, 1], 1e-6);
    expect(b.tp).toBe(1);
    const r = labelComponents26(new Uint8Array(12).fill(1, 0, 5).fill(1, 6, 11), [12, 1, 1]);
    expect(r.count).toBe(2);
    expect(b.refComponents.map((c) => c.detected)).toEqual([true, false]);
  });
  it('detection is by overlap, not by the blob centroid', () => {
    // Lesion x 0..3; prediction x 3..9 overlaps it at x = 3 while its centroid (x = 6) lies outside.
    const ref = new Uint8Array(12).fill(1, 0, 4);
    const pred = new Uint8Array(12).fill(1, 3, 10);
    expect(lesionDetection(ref, pred, [12, 1, 1], [1, 1, 1], 0.002)).toMatchObject({ refLesions: 1, tp: 1 });
    // And a blob whose centroid would fall in a lesion's gap but touches no lesion voxel does not detect it.
    const ring = new Uint8Array([1, 1, 0, 1, 1]);
    const centre = new Uint8Array([0, 0, 1, 0, 0]);
    expect(lesionDetection(ring, centre, [5, 1, 1], [1, 1, 1], 0.002)).toMatchObject({ tp: 0, fn: 2 });
  });
});

describe('tumour inclusion', () => {
  it('is the share of reference tumour voxels the model calls liver or tumour; undefined without reference tumour', () => {
    // Hand-counted: reference tumour at x = 1, 2; the model labels x = 1 as tumour and x = 2 as background.
    const grid = { dims: [4, 1, 1] as const, spacing: [1, 1, 1] as const };
    const refMask = new Uint8Array([1, 2, 2, 0]);
    const predMask = new Uint8Array([8, 9, 0, 0]);
    const predLabels = { 8: 'liver', 9: 'tumor' };
    expect(scoreTumourInclusion({ refMask, refGrid: grid, predMask, predGrid: grid, predLabels })).toBeCloseTo(0.5, 12);
    // A liver-only model that labels the tumour voxel as liver includes it.
    expect(scoreTumourInclusion({ refMask, refGrid: grid, predMask: new Uint8Array([8, 8, 8, 0]), predGrid: grid, predLabels: { 8: 'liver' } })).toBe(1);
    expect(scoreTumourInclusion({ refMask: new Uint8Array([1, 1, 0, 0]), refGrid: grid, predMask, predGrid: grid, predLabels })).toBeUndefined();
  });
});

describe('agreement statistics', () => {
  const sf = [
    [9, 2, 5, 8],
    [6, 1, 3, 2],
    [8, 4, 6, 8],
    [7, 1, 2, 6],
    [10, 5, 6, 9],
    [6, 2, 4, 7],
  ];
  it('ICC(A,1) reproduces Shrout & Fleiss (1979) Table 2: ICC(2,1) = 0.29', () => {
    // Shrout & Fleiss (1979), Psychological Bulletin 86(2):420-428, Table 2 (6 targets, 4 judges).
    expect(intraclassCorrelation(sf).icc21.icc).toBeCloseTo(0.2898, 3);
    // numpy, from the two-way ANOVA mean squares: 0.2897637795275592
    expect(intraclassCorrelation(sf).icc21.icc).toBeCloseTo(0.2897637795275592, 12);
    expect(intraclassCorrelation([[1, 1], [2, 2], [3, 3]]).icc21.icc).toBeCloseTo(1, 10);
    expect(() => intraclassCorrelation([[1, 2]])).toThrow();
  });
  it('the reused ICC(2,1) equals the released ICC(A,1) on volume-like pairs', () => {
    const cases = [
      sf,
      [[1000, 1010], [1100, 1110], [1200, 1210]],
      [[1000, 1100], [1100, 1190], [1200, 1280]],
      [[1500.5, 1460.2], [1720.1, 1801.9], [1333.3, 1290.0], [1655.0, 1702.4], [1499.9, 1433.1]],
      [[3, 7], [9, 1], [4, 4], [6, 2]],
    ];
    for (const x of cases) expect(intraclassCorrelation(x).icc21.icc).toBeCloseTo(releasedIccA1(x), 12);
  });
  it('Wilson 95% interval', () => {
    // Wilson (1927) score interval, 8 of 10:
    // scipy.stats.binomtest(8, 10).proportion_ci(0.95, method='wilson') = (0.4901624715366418, 0.9433178485456248)
    const { low, high } = wilsonInterval(8, 10);
    expect(low).toBeCloseTo(0.4902, 3);
    expect(high).toBeCloseTo(0.9433, 3);
    expect(low).toBeCloseTo(0.4901624715366418, 6);
    expect(high).toBeCloseTo(0.9433178485456248, 6);
    const none = wilsonInterval(0, 0);
    expect([none.low, none.high].every(Number.isNaN)).toBe(true);
  });
});

function rec(
  model: string,
  caseId: string,
  over: Partial<BenchmarkRecord> = {},
  seg: Partial<BenchmarkRecord['segmentation'] extends (infer T)[] | undefined ? T : never> = {}
): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}-${caseId}-${JSON.stringify(over.postprocess ?? [])}`,
    profileId: 'p',
    datasetName: 'hcc_tace_seg',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: model },
    case: { caseId, imageName: caseId },
    runtime: { provider: 'cpu', inferMs: 1000, totalMs: 1 },
    segmentation: [
      { label: 1, dice: 0.9, iou: 0.8, precision: 1, recall: 1, f1: 0.9, tp: 1, fp: 0, fn: 0, refVoxels: 1000, predVoxels: 1100, volumeDiffMl: 100, volumetricSimilarity: 1, hd95Mm: 3, assdMm: 1, ...seg },
    ],
    createdAt: '',
    appVersion: 'x',
    ...over,
  };
}

describe('post-processing is part of the dataset key', () => {
  it('records with different post-processing never share a comparison matrix', () => {
    expect(datasetKey(rec('A', 'c1'))).toBe('hcc-tace-seg');
    expect(datasetKey(rec('A', 'c1', { postprocess: ['fov', 'lcc'] }))).toBe('hcc-tace-seg [fov+lcc]');
    const rs = ['c1', 'c2'].flatMap((c) => [rec('A', c), rec('A', c, { postprocess: ['lcc'] }, { dice: 0.95 }), rec('B', c)]);
    const m = recordsToMatrix(rs, { label: 1, metric: 'dice' });
    expect(m.datasets).toEqual(['hcc-tace-seg', 'hcc-tace-seg [lcc]']);
    const base = recordsToMatrix(rs, { dataset: 'hcc-tace-seg', label: 1, metric: 'dice' });
    expect(base.values.flat()).toEqual([0.9, 0.9, 0.9, 0.9]);
  });
});

describe('report: NSD, lesion detection, volume agreement, methods', () => {
  const cases = ['c1', 'c2', 'c3'];
  const withNew = cases.flatMap((c, i) => [
    // Group-scored records (../src/lib/metrics/label-groups) carry the marker the report needs for "whole_liver".
    rec('A', c, { labelGroups: 'liver-tumour', postprocess: ['lcc'], lesions: { minVolumeMl: 0.5, refLesions: 2, tp: 1 + (i % 2), fn: 1 - (i % 2), fpComponents: i } }, {
      nsd2Mm: 0.8 + i / 100,
      nsd5Mm: 0.9,
      refVolumeMl: 1000 + 100 * i,
      predVolumeMl: 1010 + 100 * i,
    }),
    rec('B', c, { labelGroups: 'liver-tumour', postprocess: ['lcc'] }, { nsd2Mm: 0.7 + i / 50, nsd5Mm: 0.85, refVolumeMl: 1000 + 100 * i, predVolumeMl: 1100 + 90 * i }),
  ]);
  const filesP = buildReportFiles(withNew, { salt: SALT });
  // Dataset names reach the files as pseudonyms (../benchmark/export-privacy).
  const hcc = pseudonym(SALT, 'dataset', 'hcc-tace-seg');
  it('per_case/summary carry NSD and the Friedman analysis covers it', async () => {
    const files = await filesP;
    expect(files['per_case.csv']!.split('\n')[0]).toContain('nsd2Mm,nsd5Mm');
    expect(files['summary.csv']).toContain(`${await hcc} [lcc],whole_liver,nsd2Mm`);
    expect(files['REPORT.md']).toContain(`## ${await hcc} [lcc] — whole_liver — nsd2Mm`);
  });
  it('lesion detection: pooled sensitivity with Wilson CI and FP per case', async () => {
    const rows = lesionDetectionRows(withNew);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dataset: 'hcc-tace-seg [lcc]', model: 'A@1', cases: 3, tp: 4, fn: 2, fpPerCase: 1 });
    expect(rows[0]!.sensitivity).toBeCloseTo(4 / 6, 10);
    const files = await filesP;
    expect(files['lesion_detection.csv']).toBeDefined();
    expect(files['REPORT.md']).toContain('## Lesion detection');
  });
  it('volume agreement: Bland–Altman + ICC per model × dataset', async () => {
    const files = await filesP;
    const rows = volumeAgreementRows(withNew);
    const a = rows.find((r) => r.model === 'A@1')!;
    expect(a.n).toBe(3);
    expect(a.bias).toBeCloseTo(10, 10);
    expect(a.loaLow).toBeCloseTo(10, 10);
    expect(a.icc).toBeGreaterThan(0.99);
    // Review of #196: a structure column, cases without a volume, and the ICC's 95% CI were added.
    expect(files['volume_agreement.csv']!.split('\n')[0]).toBe('dataset,structure,model,n,n_without_volume,mean_ref_ml,mean_pred_ml,bias_ml,sd_diff_ml,loa_low_ml,loa_high_ml,icc_a1,icc_ci95_lo,icc_ci95_hi');
    expect(files['REPORT.md']).toContain('## Volume agreement');
  });
  it('methods state the post-processing applied', async () => {
    const files = await filesP;
    expect(files['REPORT.md']).toMatch(/Post-processing: largest 3-D connected component/);
    expect(files['REPORT.md']).not.toMatch(/no post-processing \(no largest/);
  });
  it('old records (no new fields) still analyse; new sections are omitted; volumes derived from volumeDiffMl', async () => {
    const old = cases.flatMap((c) => [rec('A', c), rec('B', c, {}, { dice: 0.8 })]);
    const f = await buildReportFiles(old, { salt: SALT });
    expect(f['lesion_detection.csv']).toBeUndefined();
    expect(f['REPORT.md']).not.toContain('## Lesion detection');
    expect(f['REPORT.md']).not.toContain('nsd2Mm');
    expect(f['REPORT.md']).toMatch(/no post-processing/i);
    // 1000 → 1100 voxels with a 100 mL difference ⇒ 1 mL voxels
    const v = volumeAgreementRows(old);
    expect(v[0]!.bias).toBeCloseTo(100, 10);
  });
});
