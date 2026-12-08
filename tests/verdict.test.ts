/**
 * The verdict sentence generator (src/lib/benchmark/verdict.ts) and the
 * Level 0 answer built from the paired leaderboard (src/lib/benchmark/answer.ts).
 */

import { describe, expect, it } from 'vitest';
import {
  CHIP_LABEL,
  MAX_SENTENCE,
  MIN_VERDICT_CASES,
  ciLabel,
  decimalsFor,
  displayNames,
  evidenceFromPair,
  familySize,
  findPair,
  headlinePair,
  metricInfo,
  metricVerdict,
  rankChips,
  signed,
  verdict,
  type MetricEvidence,
} from '../src/lib/benchmark/verdict';
import { comparisonAnswer, headlineMetrics } from '../src/lib/benchmark/answer';
import { pairedLeaderboard, type PairComparison } from '../src/lib/stats/paired-t';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { compareMetricsFor, metricMapsByModel, patientOfCase } from '../src/lib/eval/compare-records';

const DICE = metricInfo('dice', 'Dice', true);
const HD95 = metricInfo('hd95', 'HD95 (mm)', false);
const ASSD = metricInfo('assd', 'ASSD (mm)', false);

function ev(over: Partial<MetricEvidence> = {}): MetricEvidence {
  return {
    metric: DICE,
    a: 'Model A',
    b: 'Model B',
    n: 50,
    meanA: 0.9,
    meanB: 0.86,
    meanDiff: 0.04,
    ciLow: 0.02,
    ciHigh: 0.06,
    ciLevel: 0.95,
    ciSource: 't',
    significant: true,
    p: 0.001,
    alpha: 0.05,
    correction: 'holm',
    family: 1,
    ...over,
  };
}

const MINUS = '−';

describe('number formatting', () => {
  it('signs numbers with a true minus and never prints a signed zero', () => {
    expect(signed(0.04, 2)).toBe('+0.04');
    expect(signed(-2.3, 1)).toBe(`${MINUS}2.3`);
    expect(signed(0, 2)).toBe('0.00');
    expect(signed(-0, 2)).toBe('0.00');
    expect(signed(-0.001, 2)).toBe('0.00');
    expect(signed(0.004, 2)).toBe('0.00');
  });
  it('labels the interval like the detailed results', () => {
    expect(ciLabel(0.95)).toBe('95% CI');
    expect(ciLabel(0.975)).toBe('97.5% CI');
    expect(ciLabel(0.9)).toBe('90% CI');
  });
  it('picks decimals from the interval width and never shows an excluded 0 as 0', () => {
    expect(decimalsFor(2, 0.02, 0.06, true)).toBe(2);
    expect(decimalsFor(2, 0.026, 0.0435, true)).toBe(3);
    expect(decimalsFor(1, -1.9, -0.7, true)).toBe(1);
    expect(decimalsFor(1, -0.47, -0.27, true)).toBe(2);
    // Wide interval, tiny lower bound: more decimals until the bound is not 0.
    expect(decimalsFor(2, 0.0004, 0.2, true)).toBe(4);
    // Degenerate interval (all differences equal) keeps the metric's decimals.
    expect(decimalsFor(2, 0.03, 0.03, true)).toBe(2);
    // Capped at 4 from the width.
    expect(decimalsFor(2, -1e-9, 1e-9, false)).toBe(4);
  });
});

describe('metricVerdict: the four chips', () => {
  it('clear: names the better model, the measure, the size, the CI and the cases', () => {
    const v = metricVerdict(ev());
    expect(v.chip).toBe('clear');
    expect(v.better).toBe('Model A');
    expect(v.sentence).toBe(
      'Model A overlaps the reference better than Model B: Dice +0.04 (95% CI +0.02 to +0.06) across 50 cases.',
    );
  });

  it('clear for B when the difference A − B is negative on a higher-is-better measure', () => {
    const v = metricVerdict(ev({ meanDiff: -0.04, ciLow: -0.06, ciHigh: -0.02 }));
    expect(v.chip).toBe('clear');
    expect(v.better).toBe('Model B');
    // Printed as better − worse, so positive again.
    expect(v.sentence).toBe(
      'Model B overlaps the reference better than Model A: Dice +0.04 (95% CI +0.02 to +0.06) across 50 cases.',
    );
  });

  it('none: does not name a winner and never says "the same"', () => {
    const v = metricVerdict(ev({ meanDiff: -0.01, ciLow: -0.03, ciHigh: 0.01, significant: false, p: 0.3 }));
    expect(v.chip).toBe('none');
    expect(v.better).toBeUndefined();
    expect(v.sentence).toBe(
      `No clear difference in overlap between Model A and Model B (Dice ${MINUS}0.01, 95% CI ${MINUS}0.03 to +0.01, 50 cases).`,
    );
    expect(v.sentence).not.toMatch(/same|equal|equivalent/i);
  });

  it('none, not equivalent, when p is large but no margin is set', () => {
    const v = metricVerdict(ev({ meanDiff: 0.001, ciLow: -0.002, ciHigh: 0.004, significant: false, p: 0.6 }));
    expect(v.chip).toBe('none');
  });

  it('equivalent: only with a margin and the TOST interval strictly inside ±margin', () => {
    const base = ev({ meanDiff: 0.004, ciLow: -0.006, ciHigh: 0.014, significant: false, p: 0.4 });
    const eq = { margin: 0.02, ciLow: -0.004, ciHigh: 0.012, ciLevel: 0.9, equivalent: true };
    const v = metricVerdict({ ...base, equivalence: eq });
    expect(v.chip).toBe('equivalent');
    expect(v.sentence).toBe(
      `Model A and Model B are equivalent within ±0.02 on overlap: Dice +0.004 (90% CI ${MINUS}0.004 to +0.012), 50 cases.`,
    );
    // Touching the margin is not inside it.
    expect(metricVerdict({ ...base, equivalence: { ...eq, ciHigh: 0.02 } }).chip).toBe('none');
    // The TOST result must agree.
    expect(metricVerdict({ ...base, equivalence: { ...eq, equivalent: false } }).chip).toBe('none');
    // Margin 0 is off.
    expect(metricVerdict({ ...base, equivalence: { ...eq, margin: 0 } }).chip).toBe('none');
  });

  it('equivalent with patient clusters needs the patient-level interval inside the margin too', () => {
    const eq = { margin: 0.02, ciLow: -0.004, ciHigh: 0.012, ciLevel: 0.9, equivalent: true };
    const clustered = ev({ meanDiff: 0.004, significant: false, ciSource: 'patient-bootstrap', clusters: 12, equivalence: eq });
    expect(metricVerdict({ ...clustered, ciLow: -0.01, ciHigh: 0.025 }).chip).toBe('none');
    expect(metricVerdict({ ...clustered, ciLow: -0.01, ciHigh: 0.019 }).chip).toBe('equivalent');
  });

  it('equivalent wins over a clear but small difference inside the margin', () => {
    const v = metricVerdict(
      ev({
        meanDiff: 0.005,
        ciLow: 0.002,
        ciHigh: 0.008,
        equivalence: { margin: 0.02, ciLow: 0.003, ciHigh: 0.007, ciLevel: 0.9, equivalent: true },
      }),
    );
    expect(v.chip).toBe('equivalent');
  });

  it('too few: below the minimum, with no test, or with no interval', () => {
    const few = metricVerdict(ev({ n: MIN_VERDICT_CASES - 1 }));
    expect(few.chip).toBe('too-few');
    expect(few.sentence).toBe('Too few cases to judge overlap: 9 paired cases; a verdict needs at least 10.');
    expect(metricVerdict(ev({ n: MIN_VERDICT_CASES })).chip).toBe('clear');
    const none = metricVerdict(ev({ n: 1, meanDiff: NaN, ciLow: NaN, ciHigh: NaN }));
    expect(none.chip).toBe('too-few');
    expect(none.sentence).toBe('Too few cases to judge overlap: the models share 1 case.');
    expect(metricVerdict(ev({ n: 0, meanDiff: NaN, ciLow: NaN, ciHigh: NaN })).sentence).toBe(
      'Too few cases to judge overlap: the models share 0 cases.',
    );
    const nan = metricVerdict(ev({ ciHigh: NaN }));
    expect(nan.chip).toBe('too-few');
    expect(nan.sentence).toBe('Too few cases to judge overlap: no interval could be computed.');
    expect(metricVerdict(ev({ ciLow: -Infinity })).chip).toBe('too-few');
  });

  it('a CI touching 0 exactly is not a clear difference', () => {
    expect(metricVerdict(ev({ ciLow: 0, ciHigh: 0.06, significant: false })).chip).toBe('none');
    expect(metricVerdict(ev({ ciLow: -0.06, ciHigh: 0, significant: false })).chip).toBe('none');
    // Even if a (stale) significance flag says otherwise.
    expect(metricVerdict(ev({ ciLow: 0, ciHigh: 0.06, significant: true })).chip).toBe('none');
    expect(metricVerdict(ev({ ciLow: -0, ciHigh: 0.06, significant: true })).chip).toBe('none');
  });

  it('negative zero differences print as 0, with no sign', () => {
    const v = metricVerdict(ev({ meanDiff: -0, ciLow: -0.02, ciHigh: 0.02, significant: false, p: 1 }));
    expect(v.chip).toBe('none');
    expect(v.sentence).toContain('(Dice 0.00, 95% CI');
    expect(v.sentence).not.toContain(`${MINUS}0.00,`);
  });

  it('a clear interval that loses after the correction says so', () => {
    const v = metricVerdict(ev({ significant: false, p: 0.09, family: 3 }));
    expect(v.chip).toBe('none');
    expect(v.lostToCorrection).toBe(true);
    expect(v.sentence).toContain('after correcting for 3 comparisons');
  });

  it('a clear interval needs the corrected test to agree', () => {
    expect(metricVerdict(ev({ significant: false })).chip).toBe('none');
  });
});

describe('direction flips for lower-is-better measures', () => {
  it('a negative difference A − B on HD95 makes A better, printed with mm', () => {
    const v = metricVerdict(
      ev({ metric: HD95, meanA: 3.8, meanB: 6.1, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 }),
    );
    expect(v.chip).toBe('clear');
    expect(v.better).toBe('Model A');
    expect(v.sentence).toBe(
      `Model A has a smaller boundary error than Model B: HD95 ${MINUS}2.3 mm (95% CI ${MINUS}3.1 to ${MINUS}1.5) across 50 cases.`,
    );
  });

  it('a positive difference A − B on HD95 makes B better', () => {
    const v = metricVerdict(ev({ metric: HD95, meanDiff: 2.3, ciLow: 1.5, ciHigh: 3.1 }));
    expect(v.better).toBe('Model B');
    expect(v.sentence).toContain(`Model B has a smaller boundary error than Model A: HD95 ${MINUS}2.3 mm`);
  });

  it('Brier and foundation metrics use their own words', () => {
    const brier = metricVerdict(ev({ metric: metricInfo('brier', 'Brier score (per case)', false), meanDiff: -0.07, ciLow: -0.107, ciHigh: -0.033 }));
    expect(brier.sentence).toMatch(/^Model A gives more accurate probabilities than Model B: Brier −0\.07/);
    const fm = metricVerdict(ev({ metric: metricInfo('fm:pope:accuracy', 'POPE · accuracy', true) }));
    expect(fm.sentence).toBe('Model A scores higher on POPE · accuracy than Model B: +0.04 (95% CI +0.02 to +0.06) across 50 cases.');
    const fmLow = metricVerdict(ev({ metric: metricInfo('fm:chair:chairi', 'CHAIR · chairi', false), meanDiff: -0.04, ciLow: -0.06, ciHigh: -0.02 }));
    expect(fmLow.sentence).toMatch(/^Model A scores lower on CHAIR · chairi than Model B: −0\.04/);
  });
});

describe('verdict over several measures', () => {
  it('agreeing measures keep the primary sentence', () => {
    const v = verdict([ev(), ev({ metric: HD95, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 })]);
    expect(v.chip).toBe('clear');
    expect(v.mixed).toBe(false);
    expect(v.sentence).toBe(v.perMetric[0]!.sentence);
    expect(v.perMetric.map((m) => m.chip)).toEqual(['clear', 'clear']);
    expect(v.detail).toContain('Other measures are context');
  });

  it('mixed results say which model is better where, and where there is no clear difference', () => {
    const v = verdict([
      ev({ a: 'B', b: 'A' }),
      ev({ a: 'B', b: 'A', metric: HD95, meanDiff: 0.4, ciLow: -0.5, ciHigh: 1.3, significant: false, p: 0.4 }),
    ]);
    expect(v.mixed).toBe(true);
    expect(v.chip).toBe('clear');
    expect(v.sentence).toBe('B is better on overlap; no clear difference on boundary error.');
  });

  it('conflicting winners are both named', () => {
    const v = verdict([
      ev(),
      ev({ metric: HD95, meanDiff: 2.3, ciLow: 1.5, ciHigh: 3.1 }),
      ev({ metric: ASSD, meanDiff: 0.1, ciLow: -0.2, ciHigh: 0.4, significant: false }),
    ]);
    expect(v.sentence).toBe(
      'Model A is better on overlap; Model B is better on boundary error; no clear difference on average boundary error.',
    );
  });

  it('a primary with no clear difference and a clear secondary is mixed too', () => {
    const v = verdict([
      ev({ meanDiff: 0.001, ciLow: -0.01, ciHigh: 0.012, significant: false, p: 0.8 }),
      ev({ metric: HD95, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 }),
    ]);
    expect(v.chip).toBe('none');
    expect(v.sentence).toBe('No clear difference on overlap; Model A is better on boundary error.');
  });

  it('too-few secondaries neither mix the verdict nor count as context', () => {
    const v = verdict([ev(), ev({ metric: HD95, n: 4 })]);
    expect(v.mixed).toBe(false);
    expect(v.perMetric[1]!.chip).toBe('too-few');
    expect(v.detail).not.toContain('Other measures');
  });

  it('a too-few primary sets the chip whatever the others say', () => {
    const v = verdict([ev({ n: 5 }), ev({ metric: HD95 })]);
    expect(v.chip).toBe('too-few');
    expect(v.mixed).toBe(false);
    expect(v.sentence).toMatch(/^Too few cases/);
    expect(v.detail).toContain('a verdict needs 10 cases');
  });

  it('rejects an empty list', () => {
    expect(() => verdict([])).toThrow();
  });
});

describe('detail: how we decided', () => {
  it('names the test, the correction, p and α', () => {
    expect(verdict([ev({ family: 3, p: 0.0042 })]).detail).toBe(
      'Paired t-test on the same 50 cases, Holm correction for 3 comparisons, p = 0.004 (α\u00a00.05).',
    );
    expect(verdict([ev({ family: 3, correction: 'bh' })]).detail).toContain('Benjamini–Hochberg correction for 3');
    expect(verdict([ev({ family: 3, correction: 'none' })]).detail).toContain('no correction for 3 comparisons');
    expect(verdict([ev({ p: 0.00001 })]).detail).toContain('p < 0.001');
  });
  it('mentions a patient-level interval, TOST and a missing test', () => {
    expect(verdict([ev({ ciSource: 'patient-bootstrap', clusters: 18 })]).detail).toContain(
      'patient-level bootstrap over 18 patients',
    );
    const eq = verdict([
      ev({
        significant: false,
        meanDiff: 0.001,
        ciLow: -0.004,
        ciHigh: 0.006,
        equivalence: { margin: 0.02, ciLow: -0.003, ciHigh: 0.005, ciLevel: 0.9, equivalent: true },
      }),
    ]);
    expect(eq.detail).toContain('TOST');
    const none = verdict([ev({ n: 1, meanDiff: NaN, ciLow: NaN, ciHigh: NaN, reason: 'Only 1 case is shared.' })]);
    expect(none.detail).toBe('No paired test ran: Only 1 case is shared.');
  });
});

describe('copy length', () => {
  const longA = 'nnUNet-3d-fullres-ensemble-five-fold-v2.1';
  const longB = 'SegResNet-with-deep-supervision-and-tta';
  const cases: MetricEvidence[] = [
    ev(),
    ev({ a: longA, b: longB }),
    ev({ a: longA, b: longB, metric: ASSD, meanDiff: -0.374, ciLow: -0.4704, ciHigh: -0.2679, n: 12345 }),
    ev({ a: longA, b: longB, significant: false, ciLow: -0.01, ciHigh: 0.03 }),
    ev({ a: longA, b: longB, significant: false, family: 12, p: 0.2 }),
    ev({
      a: longA,
      b: longB,
      significant: false,
      equivalence: { margin: 0.025, ciLow: -0.0123, ciHigh: 0.0211, ciLevel: 0.9, equivalent: true },
      ciLow: -0.015,
      ciHigh: 0.024,
    }),
    ev({ a: longA, b: longB, n: 3 }),
    ev({ a: longA, b: longB, metric: metricInfo('fm:closed-vqa:exact-match-accuracy-long-name', 'Closed VQA · exact-match-accuracy-long-name', true) }),
  ];
  it.each(cases.map((c, i) => [i, c] as const))('sentence %i is at most 120 characters', (_, c) => {
    const s = metricVerdict(c).sentence;
    expect(s.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(s.endsWith('.') || s.endsWith('…')).toBe(true);
  });
  it('mixed sentences stay within 120 characters with long names', () => {
    const v = verdict([
      ev({ a: longA, b: longB }),
      ev({ a: longA, b: longB, metric: HD95, meanDiff: 2.3, ciLow: 1.5, ciHigh: 3.1 }),
      ev({ a: longA, b: longB, metric: ASSD, significant: false, ciLow: -0.1, ciHigh: 0.2 }),
    ]);
    expect(v.sentence.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(v.sentence).toContain('results differ on');
  });
  it('the chip labels are the spec words', () => {
    expect(Object.values(CHIP_LABEL)).toEqual([
      'Clear difference',
      'No clear difference',
      'Equivalent within margin',
      'Too few cases',
    ]);
  });
});

/** Three models on 12 cases: X ≫ Y ≈ Z on Dice. */
function threeModels(n = 12) {
  const ids = Array.from({ length: n }, (_, i) => `c${i}`);
  const wobble = (i: number) => ((i * 37) % 11) / 1000;
  const map = (f: (i: number) => number) => new Map(ids.map((id, i) => [id, f(i)]));
  return [
    { id: 'X@1', values: map((i) => 0.9 + wobble(i)) },
    { id: 'Y@1', values: map((i) => 0.8 + wobble((i + 3) % n)) },
    { id: 'Z@1', values: map((i) => 0.8 + wobble((i + 5) % n)) },
  ];
}

describe('from the paired leaderboard', () => {
  it('orients the evidence and flips difference and interval with it', () => {
    const lb = pairedLeaderboard(threeModels(), { higherIsBetter: true });
    const c = findPair(lb, 'X@1', 'Y@1')!;
    expect(c.a).toBe('X@1');
    const asIs = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: familySize(lb) });
    const flipped = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 3, orient: { a: 'Y@1', b: 'X@1' } });
    expect(flipped.a).toBe('Y@1');
    expect(flipped.meanDiff).toBeCloseTo(-asIs.meanDiff, 12);
    expect(flipped.ciLow).toBeCloseTo(-asIs.ciHigh, 12);
    expect(flipped.ciHigh).toBeCloseTo(-asIs.ciLow, 12);
    expect(flipped.meanA).toBe(asIs.meanB);
    expect(asIs.ciLevel).toBeCloseTo(0.95, 12);
    expect(asIs.family).toBe(3);
    expect(metricVerdict(asIs).better).toBe('X@1');
    expect(metricVerdict(flipped).better).toBe('X@1');
  });

  it('uses display names when they are unique', () => {
    const nameOf = displayNames(['nnUNet-3d@imported', 'UNet-baseline@imported']);
    expect(nameOf('nnUNet-3d@imported')).toBe('nnUNet-3d');
    const clash = displayNames(['m@1', 'm@2']);
    expect(clash('m@1')).toBe('m@1');
  });

  it('a pair with no shared cases gives too few, with the reason', () => {
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: new Map([['x', 1]]) },
        { id: 'B', values: new Map([['y', 1]]) },
      ],
      {},
    );
    const e = evidenceFromPair(lb.comparisons[0]!, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 0 });
    const v = verdict([e]);
    expect(v.chip).toBe('too-few');
    expect(v.detail).toContain('No paired test ran: No cases are shared');
  });

  it('carries the TOST interval only with a margin', () => {
    const models = threeModels();
    const lb = pairedLeaderboard([models[1]!, models[2]!], { equivalenceMargin: 0.05 });
    const c = lb.comparisons[0]!;
    const withMargin = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1, margin: 0.05 });
    expect(withMargin.equivalence?.ciLevel).toBeCloseTo(0.9, 12);
    expect(metricVerdict(withMargin).chip).toBe('equivalent');
    expect(evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1 }).equivalence).toBeUndefined();
  });

  it('a comparison without a test has no p and no interval', () => {
    const c: PairComparison = {
      a: 'A',
      b: 'B',
      alignment: { n: 1, onlyA: [], onlyB: [], nonFinite: [] },
      test: null,
      pAdjusted: NaN,
      significant: false,
    };
    const e = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 0 });
    expect(Number.isNaN(e.ciLow)).toBe(true);
    expect(e.reason).toBeUndefined();
  });

  it('headline pair: the two models, the top two, or the best against the baseline', () => {
    const lb = pairedLeaderboard(threeModels(), {});
    expect(headlinePair(lb, 'all-pairs')).toEqual({ a: 'X@1', b: lb.rows[1]!.id });
    const vs = pairedLeaderboard(threeModels(), { mode: 'vs-baseline', baseline: 'Z@1' });
    expect(headlinePair(vs, 'vs-baseline', 'Z@1')).toEqual({ a: 'X@1', b: 'Z@1' });
    expect(headlinePair(vs, 'vs-baseline', undefined)).toBeUndefined();
  });

  it('rank chips: Best, Similar and Worse against the top model, only with all pairs and 3+ models', () => {
    const lb = pairedLeaderboard(threeModels(), {});
    const chips = rankChips(lb, 'all-pairs', { metric: DICE })!;
    expect(chips.get('X@1')).toBe('best');
    expect(chips.get('Y@1')).toBe('worse');
    expect(chips.get('Z@1')).toBe('worse');
    expect(rankChips(lb, 'vs-baseline', { metric: DICE })).toBeNull();
    const two = pairedLeaderboard(threeModels().slice(0, 2), {});
    expect(rankChips(two, 'all-pairs', { metric: DICE })).toBeNull();
    // Y and Z are close: with Y on top they are similar.
    const yz = threeModels();
    const lbYz = pairedLeaderboard([yz[1]!, yz[2]!, { id: 'W@1', values: new Map([...yz[1]!.values].map(([k, v]) => [k, v - 0.2])) }], {});
    const c2 = rankChips(lbYz, 'all-pairs', { metric: DICE })!;
    expect(c2.get(lbYz.rows[1]!.id)).toBe('similar');
    expect(c2.get('W@1')).toBe('worse');
    // Too few shared cases.
    const small = pairedLeaderboard(threeModels(5), {});
    expect(rankChips(small, 'all-pairs', { metric: DICE })!.get(small.rows[1]!.id)).toBe('too-few');
  });
});

describe('the bundled example pair', () => {
  async function exampleRecords() {
    const f = exampleResultsFile('segmentation');
    const rows = await parseSegResultsFile(f.name, f.bytes);
    return segRowsToRecords(rows, { profileId: 'p', appVersion: 't', datasetName: f.name, createdAt: '2026-01-01T00:00:00Z' });
  }

  function answerFor(records: Awaited<ReturnType<typeof exampleRecords>>, metric: 'dice' | 'hd95' | 'assd', margin = 0) {
    const options = compareMetricsFor(records);
    const info = options.find((m) => m.key === metric)!;
    const maps = metricMapsByModel(records, metric);
    const models = [...maps.keys()].sort();
    const clusterOf = patientOfCase(records);
    const lb = pairedLeaderboard(
      models.map((id) => ({ id, values: maps.get(id)! })),
      { higherIsBetter: info.higherIsBetter, equivalenceMargin: margin, clusterOf, bootstrap: { seed: 20240501 } },
    );
    return { lb, answer: comparisonAnswer({ records, lb, metric, metricOptions: options, models, mode: 'all-pairs', baseline: models[0]!, adjust: 'holm', alpha: 0.05, margin, clusterOf })! };
  }

  it('headline measures: the selected one first, IoU left out', async () => {
    const options = compareMetricsFor(await exampleRecords());
    expect(headlineMetrics(options, 'dice').map((m) => m.key)).toEqual(['dice', 'hd95', 'assd']);
    expect(headlineMetrics(options, 'hd95').map((m) => m.key)).toEqual(['hd95', 'dice', 'assd']);
    expect(headlineMetrics(options, 'iou').map((m) => m.key)).toEqual(['iou', 'dice', 'hd95', 'assd']);
    expect(headlineMetrics(options, 'auroc')).toEqual([]);
  });

  it('Dice: a clear difference for nnUNet-3d, with the patient-level interval the details show', async () => {
    const { lb, answer } = answerFor(await exampleRecords(), 'dice');
    const c = lb.comparisons[0]!;
    const boot = c.clusterBootstrap!;
    expect(boot.clusters).toBe(18);
    expect(answer.verdict.chip).toBe('clear');
    expect(answer.names).toEqual({ a: 'nnUNet-3d', b: 'UNet-baseline' });
    expect(answer.verdict.perMetric.map((m) => [m.metric.key, m.chip])).toEqual([
      ['dice', 'clear'],
      ['hd95', 'clear'],
      ['assd', 'clear'],
    ]);
    const d = decimalsFor(2, boot.ciLow, boot.ciHigh, true);
    expect(answer.verdict.sentence).toBe(
      `nnUNet-3d overlaps the reference better than UNet-baseline: Dice ${signed(c.test!.meanDiff, d)} (95% CI ${signed(boot.ciLow, d)} to ${signed(boot.ciHigh, d)}) across 24 cases.`,
    );
    expect(answer.verdict.sentence).toBe(
      'nnUNet-3d overlaps the reference better than UNet-baseline: Dice +0.035 (95% CI +0.026 to +0.043) across 24 cases.',
    );
    expect(answer.verdict.detail).toContain('patient-level bootstrap over 18 patients');
  });

  it('HD95 as the selected measure: the sentence flips to boundary error', async () => {
    const { answer } = answerFor(await exampleRecords(), 'hd95');
    expect(answer.verdict.perMetric[0]!.metric.key).toBe('hd95');
    expect(answer.verdict.sentence).toMatch(/^nnUNet-3d has a smaller boundary error than UNet-baseline: HD95 −1\.3 mm \(95% CI −1\.9 to −0\.7\) across 24 cases\.$/);
  });

  it('a margin on Dice applies to Dice only', async () => {
    const { answer } = answerFor(await exampleRecords(), 'dice', 0.05);
    expect(answer.verdict.perMetric[0]!.evidence.equivalence?.margin).toBe(0.05);
    expect(answer.verdict.perMetric[1]!.evidence.equivalence).toBeUndefined();
  });
});

describe('equivalent but different', () => {
  it('the detail says the models differ by less than the margin', () => {
    const v = verdict([
      ev({
        meanDiff: 0.005,
        ciLow: 0.002,
        ciHigh: 0.008,
        equivalence: { margin: 0.02, ciLow: 0.003, ciHigh: 0.007, ciLevel: 0.9, equivalent: true },
      }),
    ]);
    expect(v.chip).toBe('equivalent');
    expect(v.detail).toContain('The models differ, but by less than the margin.');
  });
});

describe('mixed with an equivalent primary', () => {
  it('names the equivalence, never "no clear difference", for the primary', () => {
    const v = verdict([
      ev({
        metric: HD95,
        meanDiff: -1.3,
        ciLow: -1.9,
        ciHigh: -0.7,
        equivalence: { margin: 5, ciLow: -1.8, ciHigh: -0.8, ciLevel: 0.9, equivalent: true },
      }),
      ev(),
      ev({ metric: ASSD, n: 3 }),
    ]);
    expect(v.chip).toBe('equivalent');
    expect(v.sentence).toBe('Equivalent within ±5 mm on boundary error; Model A is better on overlap.');
  });
});
