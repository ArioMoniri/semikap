/**
 * Agreement between several readers, checked against published worked
 * examples and reference software. Full-precision values were computed in
 * a Python 3.13 venv with irrCAC 0.4.4 (Gwet's package, 12 decimals), scipy 1.18.1,
 * krippendorff 0.9.0, statsmodels 0.15.0 and pingouin 0.7.0, and are
 * hard-coded here.
 */
import { describe, expect, it } from 'vitest';
import { fleissKappa, gwetAC1, krippendorffAlpha, type Rating } from '../src/lib/agreement/categorical';
import { intraclassCorrelation } from '../src/lib/agreement/icc';
import { DEFAULT_PAIR_METRICS, DICE, IOU, pairMacro, segmentationAgreement, spread, type PairMetric } from '../src/lib/agreement/segmentation';

/**
 * Krippendorff (2011), "Computing Krippendorff's alpha-reliability",
 * section C: 4 observers, 12 units, missing values; also Gwet's irrCAC
 * dataset raw_4raters. Rows are units, columns observers A-D.
 */
const K2011: Rating[][] = [
  [1, 1, null, 1],
  [2, 2, 3, 2],
  [3, 3, 3, 3],
  [3, 3, 3, 3],
  [2, 2, 2, 2],
  [1, 2, 3, 4],
  [4, 4, 4, 4],
  [1, 1, 2, 1],
  [2, 2, 2, 2],
  [null, 5, 5, 5],
  [null, null, 1, 1],
  [null, null, 3, null],
];

/**
 * Fleiss (1971) style example from Wikipedia ("Fleiss' kappa", worked
 * example): 10 subjects, 14 raters, 5 categories, given as counts per
 * category; expanded to one rating per rater.
 */
const WIKI_COUNTS = [
  [0, 0, 0, 0, 14],
  [0, 2, 6, 4, 2],
  [0, 0, 3, 5, 6],
  [0, 3, 9, 2, 0],
  [2, 2, 8, 1, 1],
  [7, 7, 0, 0, 0],
  [3, 2, 6, 3, 0],
  [2, 5, 3, 2, 2],
  [6, 5, 2, 1, 0],
  [0, 2, 2, 3, 7],
];
const WIKI: Rating[][] = WIKI_COUNTS.map((row) => row.flatMap((c, k) => Array<Rating>(c).fill(k + 1)));

describe("Fleiss' kappa", () => {
  it('reproduces the Wikipedia worked example (published 0.210) and statsmodels', () => {
    const k = fleissKappa(WIKI);
    // statsmodels.stats.inter_rater.fleiss_kappa: 0.20993070442195522.
    expect(k.coefficient).toBeCloseTo(0.20993070442195522, 12);
    expect(k.pa).toBeCloseTo(0.378021978022, 11);
    expect(k.pe).toBeCloseTo(0.212755102041, 11);
    // irrCAC: se 0.092371111606, 95% CI 0.000972732667 to 0.418888676177.
    expect(k.se).toBeCloseTo(0.092371111606, 10);
    expect(k.low).toBeCloseTo(0.000972732667, 9);
    expect(k.high).toBeCloseTo(0.418888676177, 9);
    expect(k.cases).toBe(10);
  });

  it('handles missing ratings as Gwet does (Krippendorff 2011 data)', () => {
    const k = fleissKappa(K2011);
    // irrCAC raw_4raters: 0.761169275422, se 0.153019203469, CI 0.424376279377 to 1.
    expect(k.coefficient).toBeCloseTo(0.761169275422, 11);
    expect(k.pa).toBeCloseTo(0.818181818182, 11);
    expect(k.pe).toBeCloseTo(0.238715277778, 11);
    expect(k.se).toBeCloseTo(0.153019203469, 10);
    expect(k.low).toBeCloseTo(0.424376279377, 9);
    expect(k.high).toBe(1);
    expect(k.pairedCases).toBe(11);
    expect(k.cases).toBe(12);
    expect(k.categories).toEqual(['1', '2', '3', '4', '5']);
  });

  it('refuses data with nothing to agree on', () => {
    expect(() => fleissKappa([[1], [2]])).toThrow(/two or more ratings/);
    expect(() => fleissKappa([['a', 'b']], { categories: ['a'] })).toThrow(/not one of the categories/);
  });
});

describe("Gwet's AC1", () => {
  it('reproduces irrCAC on both datasets', () => {
    const a = gwetAC1(K2011);
    // irrCAC with categories 1-5 given: 0.775444068127 (Gwet's published 0.7754 for
    // this dataset), pe 0.190321180556, se 0.142949950641, CI 0.460813348131 to 1.
    // Left to itself the Python irrCAC counts the missing value as a sixth
    // category (q = 6) and reports 0.7855; R's irrCAC and Gwet use q = 5.
    expect(a.coefficient).toBeCloseTo(0.775444068127, 11);
    expect(a.pe).toBeCloseTo(0.190321180556, 11);
    expect(a.se).toBeCloseTo(0.142949950641, 10);
    expect(a.low).toBeCloseTo(0.460813348131, 9);
    expect(a.high).toBe(1);
    const w = gwetAC1(WIKI);
    // irrCAC: 0.225614150817, se 0.093324074471, CI 0.01450042729 to 0.436727874344.
    expect(w.coefficient).toBeCloseTo(0.225614150817, 11);
    expect(w.se).toBeCloseTo(0.093324074471, 10);
    expect(w.low).toBeCloseTo(0.01450042729, 9);
    expect(w.high).toBeCloseTo(0.436727874344, 9);
  });

  it('stays high where kappa collapses on a dominant category', () => {
    // Two readers, 20 cases, agree on 18 negatives, disagree on 2.
    const data: Rating[][] = [...Array(18).fill(['neg', 'neg']), ['neg', 'pos'], ['pos', 'neg']];
    expect(fleissKappa(data).coefficient).toBeLessThan(0);
    expect(gwetAC1(data).coefficient).toBeGreaterThan(0.85);
  });
});

describe("Krippendorff's alpha", () => {
  it('reproduces Krippendorff (2011): nominal 0.743, interval 0.849', () => {
    // krippendorff 0.9.0: 0.743421052631579 and 0.8491071428571428.
    expect(krippendorffAlpha(K2011, 'nominal').alpha).toBeCloseTo(0.743421052631579, 13);
    expect(krippendorffAlpha(K2011, 'interval').alpha).toBeCloseTo(0.8491071428571428, 13);
    expect(krippendorffAlpha(K2011, 'nominal').pairable).toBe(40);
  });

  it('matches krippendorff on the Wikipedia data, and is undefined without variation', () => {
    expect(krippendorffAlpha(WIKI, 'nominal').alpha).toBeCloseTo(0.21557405653322692, 13);
    expect(krippendorffAlpha(WIKI, 'interval').alpha).toBeCloseTo(0.5437397490856346, 13);
    expect(krippendorffAlpha([[1, 1], [1, 1]], 'nominal').alpha).toBeNaN();
    expect(() => krippendorffAlpha([['a', 'b']], 'interval')).toThrow(/numbers/);
  });
});

describe('intraclass correlation', () => {
  // Shrout & Fleiss (1979), Table 2: 6 targets, 4 judges.
  const SF = [
    [9, 2, 5, 8],
    [6, 1, 3, 2],
    [8, 4, 6, 8],
    [7, 1, 2, 6],
    [10, 5, 6, 9],
    [6, 2, 4, 7],
  ];

  it('reproduces Shrout & Fleiss (1979): ICC(2,1) 0.29, ICC(3,1) 0.71, with pingouin intervals', () => {
    const r = intraclassCorrelation(SF);
    expect(r.msr).toBeCloseTo(11.241666666666669, 12);
    expect(r.msc).toBeCloseTo(32.486111111111114, 12);
    expect(r.mse).toBeCloseTo(1.019444444444442, 12);
    // pingouin.intraclass_corr: ICC(A,1) 0.289763779528 [0.02, 0.76]; ICC(C,1) 0.714840714841 [0.34, 0.95].
    // Interval limits to 1e-6 from scipy.stats.f.ppf with the same formulas.
    expect(r.icc21.icc).toBeCloseTo(0.2897637795275592, 12);
    expect(r.icc21.low).toBeCloseTo(0.018786513374712027, 6);
    expect(r.icc21.high).toBeCloseTo(0.761084369648953, 6);
    expect(r.icc31.icc).toBeCloseTo(0.7148407148407154, 12);
    expect(r.icc31.low).toBeCloseTo(0.34246476503392614, 6);
    expect(r.icc31.high).toBeCloseTo(0.9458582599553597, 6);
    expect(r.icc31.f).toBeCloseTo(11.027247956403299, 10);
    expect(r.icc31.p).toBeCloseTo(0.000134566516484335, 8);
  });

  it('drops incomplete cases and refuses too little data', () => {
    const r = intraclassCorrelation([...SF, [1, null, 2, 3]]);
    expect(r.cases).toBe(6);
    expect(() => intraclassCorrelation([[1, 2]])).toThrow(/two cases/);
  });
});

describe('segmentation agreement between readers', () => {
  // 2×2×1 grid, voxel 1×1×2 mm (0.002 mL).
  const grid = { dims: [4, 1, 1] as [number, number, number], spacing: [1, 1, 2] as [number, number, number] };
  const readers = [
    { reader: 'A', mask: new Uint8Array([1, 1, 0, 2]) },
    { reader: 'B', mask: new Uint8Array([1, 0, 0, 2]) },
    { reader: 'C', mask: new Uint8Array([1, 1, 1, 0]) },
  ];

  it('gives pairwise Dice and IoU per label, with the spread over pairs', () => {
    const ag = segmentationAgreement(readers, grid);
    expect(ag.metrics.map((m) => m.id)).toEqual(['dice', 'iou']);
    const l1 = ag.labels.find((l) => l.label === 1)!;
    expect(l1.pairs.map((p) => [p.a, p.b, p.values.dice, p.values.iou])).toEqual([
      ['A', 'B', 2 / 3, 1 / 2],
      ['A', 'C', 4 / 5, 2 / 3],
      ['B', 'C', 1 / 2, 1 / 3],
    ]);
    expect(l1.summary.dice!.mean).toBeCloseTo((2 / 3 + 4 / 5 + 1 / 2) / 3, 12);
    expect(l1.summary.dice!.min).toBe(1 / 2);
    expect(l1.summary.dice!.max).toBe(4 / 5);
    expect(l1.volumesMl).toEqual({ A: 0.004, B: 0.002, C: 0.006 });
    const l2 = ag.labels.find((l) => l.label === 2)!;
    expect(l2.summary.dice).toEqual({ mean: 1 / 3, min: 0, max: 1, n: 3 });
  });

  it('leaves pairs that both left a label empty out of the spread', () => {
    const ag = segmentationAgreement(readers, grid, { labels: [2] });
    const bc = segmentationAgreement([readers[1]!, readers[2]!, { reader: 'D', mask: new Uint8Array(4) }], grid, { labels: [2] });
    expect(ag.labels[0]!.pairs.every((p) => !p.bothEmpty)).toBe(true);
    expect(bc.labels[0]!.pairs.map((p) => p.bothEmpty)).toEqual([false, false, true]);
    expect(bc.labels[0]!.summary.dice!.n).toBe(2);
  });

  it('takes extra pair metrics, such as a surface distance from another module', () => {
    const volumeGap: PairMetric = {
      id: 'voxelGap',
      label: 'Voxel count difference',
      higherIsBetter: false,
      compute: (a, b) => Math.abs(a.reduce((s, x) => s + x, 0) - b.reduce((s, x) => s + x, 0)),
    };
    const ag = segmentationAgreement(readers, grid, { labels: [1], metrics: [...DEFAULT_PAIR_METRICS, volumeGap] });
    expect(ag.labels[0]!.pairs.map((p) => p.values.voxelGap)).toEqual([1, 1, 2]);
    expect(ag.metrics.at(-1)).toEqual({ id: 'voxelGap', label: 'Voxel count difference', higherIsBetter: false });
  });

  it('computes only the metrics asked for', () => {
    expect(DEFAULT_PAIR_METRICS).toEqual([DICE, IOU]);
    const ag = segmentationAgreement(readers, grid, { labels: [1], metrics: [IOU] });
    expect(ag.metrics.map((m) => m.id)).toEqual(['iou']);
    expect(Object.keys(ag.labels[0]!.pairs[0]!.values)).toEqual(['iou']);
  });

  it('averages each pair over the labels either reader drew', () => {
    const macro = pairMacro(segmentationAgreement(readers, grid));
    expect(macro).toEqual([
      { a: 'A', b: 'B', value: (2 / 3 + 1) / 2 },
      { a: 'A', b: 'C', value: (4 / 5 + 0) / 2 },
      { a: 'B', b: 'C', value: (1 / 2 + 0) / 2 },
    ]);
  });

  it('refuses masks off the grid, a single reader and duplicate names', () => {
    expect(() => segmentationAgreement([readers[0]!], grid)).toThrow(/two readers/);
    expect(() => segmentationAgreement([readers[0]!, { reader: 'X', mask: new Uint8Array(3) }], grid)).toThrow(/shared grid/);
    expect(() => segmentationAgreement([readers[0]!, readers[0]!], grid)).toThrow(/distinct name/);
    expect(spread([])).toEqual({ mean: NaN, min: NaN, max: NaN, n: 0 });
  });
});

describe('edge cases: everyone gives the same answer, or no residual', () => {
  const allYes: Rating[][] = [
    ['yes', 'yes', 'yes'],
    ['yes', 'yes', null],
    ['yes', 'yes', 'yes'],
  ];

  it('reports percent agreement 1 and kappa undefined with a reason instead of throwing', () => {
    const k = fleissKappa(allYes);
    expect(k.pa).toBe(1);
    expect(k.coefficient).toBeNaN();
    expect(k.low).toBeNaN();
    expect(k.undefinedReason).toMatch(/Every rating is "yes".*Declare the categories/);
    expect(gwetAC1(allYes).coefficient).toBeNaN();
  });

  it('gives AC1 = 1 when the categories are declared, while kappa stays undefined', () => {
    const ac1 = gwetAC1(allYes, { categories: ['yes', 'no'] });
    expect(ac1.coefficient).toBe(1);
    expect(ac1.pe).toBe(0);
    expect(ac1.undefinedReason).toBeUndefined();
    const k = fleissKappa(allYes, { categories: ['yes', 'no'] });
    expect(k.coefficient).toBeNaN();
    expect(k.undefinedReason).toMatch(/chance is 1/);
  });

  it('says why alpha is undefined', () => {
    const a = krippendorffAlpha(allYes, 'nominal');
    expect(a.alpha).toBeNaN();
    expect(a.undefinedReason).toMatch(/undefined/);
  });

  it('treats "1" and "1.0" as one category when every category is a number, and not otherwise', () => {
    const mixed: Rating[][] = [
      ['1', '1.0', 1],
      ['2', '2.00', '2'],
      ['1', '2', '1'],
    ];
    const asNumbers: Rating[][] = [
      [1, 1, 1],
      [2, 2, 2],
      [1, 2, 1],
    ];
    expect(fleissKappa(mixed).coefficient).toBeCloseTo(fleissKappa(asNumbers).coefficient, 14);
    expect(fleissKappa(mixed).categories).toEqual(['1', '2']);
    expect(krippendorffAlpha(mixed, 'nominal').alpha).toBeCloseTo(krippendorffAlpha(asNumbers, 'nominal').alpha, 14);
    // With text categories present, "1" and "1.0" stay apart.
    expect(fleissKappa([['1', '1.0', 'x']]).categories).toEqual(['1', '1.0', 'x']);
  });

  it('ICC with no residual: ICC(3,1) = 1 with [1, 1]; ICC(2,1) without an interval, with a note', () => {
    // Reader B is reader A plus 2: consistency is perfect, absolute agreement is not.
    const r = intraclassCorrelation([
      [1, 3],
      [2, 4],
      [5, 7],
      [4, 6],
    ]);
    expect(r.mse).toBe(0);
    expect(r.icc31).toMatchObject({ icc: 1, low: 1, high: 1, p: 0 });
    // Row means 2, 3, 6, 5 (grand 4): msr = 2 * 10 / 3; column means 3, 5: msc = 4 * 2 = 8.
    const msr = 20 / 3;
    expect(r.icc21.icc).toBeCloseTo(msr / (msr + (2 * 8) / 4), 12);
    expect(r.icc21.low).toBeNaN();
    expect(r.icc21.note).toMatch(/No residual variation/);
  });

  it('ICC is undefined when every value is the same', () => {
    const r = intraclassCorrelation([
      [3, 3],
      [3, 3],
    ]);
    expect(r.icc21.icc).toBeNaN();
    expect(r.icc31.icc).toBeNaN();
    expect(r.icc31.note).toMatch(/Undefined/);
  });
});
