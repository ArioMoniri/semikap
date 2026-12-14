/**
 * The verdict sentence generator (src/lib/benchmark/verdict.ts) and the
 * Level 0 answer built from the paired leaderboard (src/lib/benchmark/answer.ts).
 */

import { describe, expect, it } from 'vitest';
import {
  CHIP_LABEL,
  ciRange,
  MAX_SENTENCE,
  MIN_VERDICT_UNITS,
  ciLabel,
  decimalsFor,
  displayNames,
  evidenceFromPair,
  familySize,
  findPair,
  headlinePair,
  pairInterval,
  metricInfo,
  metricVerdict,
  rankChips,
  signed,
  verdict,
  type MetricEvidence,
} from '../src/lib/benchmark/verdict';
import { answerReport, comparisonAnswer, headlineMetrics } from '../src/lib/benchmark/answer';
import { ranking } from '../src/lib/benchmark/comparison-summary';
import { pairedLeaderboard, pairedTTest, type LeaderboardModel, type PairComparison } from '../src/lib/stats/paired-t';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsCsv, parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { compareMetricsFor, metricMapsByModel, patientOfCase, type CompareMetricInfo } from '../src/lib/eval/compare-records';
import { generateHtmlReport } from '../src/lib/benchmark/report';

const DICE = metricInfo('dice', 'Dice', true);
const HD95 = metricInfo('hd95', 'HD95 (mm)', false);
const ASSD = metricInfo('assd', 'ASSD (mm)', false);

function ev(over: Partial<MetricEvidence> = {}): MetricEvidence {
  return {
    metric: DICE,
    a: 'Model A',
    b: 'Model B',
    aId: 'Model A',
    bId: 'Model B',
    n: 50,
    unit: 'case',
    units: 50,
    meanA: 0.9,
    meanB: 0.86,
    meanDiff: 0.04,
    ciLow: 0.02,
    ciHigh: 0.06,
    ciLevel: 0.95,
    simultaneous: false,
    significant: true,
    p: 0.001,
    pRaw: 0.001,
    alpha: 0.05,
    correction: 'holm',
    family: 1,
    maxAbsDiff: 0.2,
    dropped: { onlyA: 0, onlyB: 0, failed: 0, failedA: 0, failedB: 0, both: 0 },
    ...over,
  };
}

const MINUS = '−';
const NOT_SIG = { significant: false, p: 0.3, pRaw: 0.3 } as const;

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
    expect(ciLabel(1 - 0.05 / 3)).toBe('98.33% CI');
    expect(ciLabel(0.9)).toBe('90% CI');
    expect(ciLabel(1 - 0.05 / 3, true)).toBe('98.33% CI (simultaneous)');
    // With the family: what the intervals cover together, not their own level.
    expect(ciLabel(1 - 0.05 / 3, true, 3)).toBe('95% CI adjusted for 3 comparisons');
    expect(ciLabel(1 - 0.05 / 4, true, 4)).toBe('95% CI adjusted for 4 comparisons');
    expect(ciLabel(0.95, false, 3)).toBe('95% CI');
    expect(ciRange(0.95, false, 1, '+0.02', '+0.06')).toBe('95% CI +0.02 to +0.06');
    expect(ciRange(1 - 0.05 / 3, true, 3, '−0.3', '+0.04')).toBe('95% CI adjusted for 3 comparisons: −0.3 to +0.04');
  });
  it('keeps the sign of an interval end that would round to 0', () => {
    // ASSD −0.31 to 0.004 used to print "−0.3 to 0.0": it was unclear whether it crossed 0.
    const d = decimalsFor(1, -0.31, 0.004, false);
    expect(d).toBe(3);
    expect(`${signed(-0.31, d)} to ${signed(0.004, d)}`).toBe(`${MINUS}0.310 to +0.004`);
    expect(decimalsFor(1, -0.31, -0.004, true)).toBe(3);
    // An end that is exactly 0 needs no more decimals.
    expect(decimalsFor(1, -0.3, 0, false)).toBe(1);
  });
  it('picks decimals from the interval width and never shows an excluded 0 as 0', () => {
    expect(decimalsFor(2, 0.02, 0.06, true)).toBe(2);
    expect(decimalsFor(2, 0.026, 0.0435, true)).toBe(3);
    expect(decimalsFor(1, -1.9, -0.7, true)).toBe(1);
    expect(decimalsFor(1, -0.47, -0.27, true)).toBe(2);
    expect(decimalsFor(2, 0.0004, 0.2, true)).toBe(4);
    expect(decimalsFor(2, 0.03, 0.03, true)).toBe(2);
    expect(decimalsFor(2, -1e-6, 1e-6, false)).toBe(4);
    // Constant differences: a half-width at rounding-noise level adds no decimals.
    expect(decimalsFor(1, -0.1 - 1e-15, -0.1 + 1e-15, true)).toBe(1);
  });
});

describe('the printed interval', () => {
  const m = (k: number, vals: number[]): LeaderboardModel => ({
    id: `M${k}`,
    values: new Map(vals.map((v, i) => [`c${i}`, v])),
  });
  const base = Array.from({ length: 14 }, (_, i) => 0.8 + ((i * 37) % 11) / 200);
  const models = [0, 0.012, 0.02, 0.03].map((shift, k) =>
    m(
      k,
      base.map((v, i) => v + shift + (((i + k) * 13) % 7) / 300),
    ),
  );

  it('is the 95% interval for one comparison or no correction', () => {
    const lb = pairedLeaderboard(models.slice(0, 2), {});
    const c = lb.comparisons[0]!;
    const one = pairInterval(c, 0.05, 1, 'holm')!;
    expect(one.level).toBeCloseTo(0.95, 12);
    expect(one.simultaneous).toBe(false);
    expect(one.low).toBeCloseTo(c.inference!.ciLow, 12);
    expect(one.high).toBeCloseTo(c.inference!.ciHigh, 12);
    expect(pairInterval(c, 0.05, 3, 'none')!.simultaneous).toBe(false);
  });

  it('is the Bonferroni simultaneous 1 − α/m interval for every pair of a corrected family', () => {
    for (const adjust of ['holm', 'bh'] as const) {
      const lb = pairedLeaderboard(models, { adjust });
      const fam = familySize(lb);
      expect(fam).toBe(6);
      for (const c of lb.comparisons) {
        const e = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust, family: fam });
        expect(e.simultaneous).toBe(true);
        expect(e.ciLevel).toBeCloseTo(1 - 0.05 / 6, 12);
        // Holm and BH reject whatever Bonferroni rejects: an interval excluding 0 is always clear.
        if (e.ciLow > 0 || e.ciHigh < 0) expect(c.significant, `${adjust} ${c.a}–${c.b}`).toBe(true);
      }
    }
  });

  it('covers all differences together at its level (seeded, Holm and BH)', () => {
    const r = mulberry32(2024);
    for (const [effects, adjust] of [
      [[0, 0, 0], 'holm'],
      [[1.5, 0.5, 0], 'holm'],
      [[1.5, 1.5, 1.5, 0.3], 'bh'],
    ] as const) {
      const reps = 600;
      let joint = 0;
      for (let rep = 0; rep < reps; rep++) {
        const ms = [{ id: 'Base', values: new Map<string, number>() }, ...effects.map((_, i) => ({ id: `M${i}`, values: new Map<string, number>() }))];
        for (let k = 0; k < 20; k++) {
          const x = gauss(r);
          ms[0]!.values.set(`c${k}`, x);
          effects.forEach((eff, i) => ms[i + 1]!.values.set(`c${k}`, x + eff + gauss(r)));
        }
        const lb = pairedLeaderboard(ms, { mode: 'vs-baseline', baseline: 'Base', adjust });
        const fam = familySize(lb);
        const ok = lb.comparisons.every((c) => {
          const e = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust, family: fam, orient: { a: c.a === 'Base' ? c.b : c.a, b: 'Base' } });
          const truth = effects[Number(e.aId.slice(1))]!;
          return e.ciLow <= truth && truth <= e.ciHigh;
        });
        if (ok) joint++;
      }
      expect(joint / reps, `${adjust} ${effects.join(',')}`).toBeGreaterThanOrEqual(0.94);
    }
  });
});

describe('metricVerdict: the chips', () => {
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
    expect(v.better).toBe('Model B');
    expect(v.betterId).toBe('Model B');
    expect(v.sentence).toBe(
      'Model B overlaps the reference better than Model A: Dice +0.04 (95% CI +0.02 to +0.06) across 50 cases.',
    );
  });

  it('clear with patients: counts patients and cases', () => {
    const v = metricVerdict(ev({ unit: 'patient', units: 18, n: 24 }));
    expect(v.sentence).toBe(
      'Model A overlaps the reference better than Model B: Dice +0.04 (95% CI +0.02 to +0.06) across 18 patients, 24 cases.',
    );
  });

  it('none: does not name a winner and never says "the same"', () => {
    const v = metricVerdict(ev({ meanDiff: -0.01, ciLow: -0.03, ciHigh: 0.01, ...NOT_SIG }));
    expect(v.chip).toBe('none');
    expect(v.better).toBeUndefined();
    expect(v.sentence).toBe(
      `No clear difference in overlap between Model A and Model B (Dice ${MINUS}0.01, 95% CI ${MINUS}0.03 to +0.01, 50 cases).`,
    );
    expect(v.sentence).not.toMatch(/same|equal|equivalent/i);
  });

  it('none, not equivalent, when p is large but no margin is set', () => {
    expect(metricVerdict(ev({ meanDiff: 0.001, ciLow: -0.002, ciHigh: 0.004, ...NOT_SIG })).chip).toBe('none');
  });

  it('exact ties (zero-variance differences) are no clear difference, not too few', () => {
    const values = new Map(Array.from({ length: 12 }, (_, i) => [`c${i}`, 0.8 + i / 100]));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values },
        { id: 'B', values: new Map(values) },
      ],
      {},
    );
    const v = metricVerdict(evidenceFromPair(lb.comparisons[0]!, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1 }));
    expect(v.chip).toBe('none');
    expect(v.sentence).toContain('Dice 0.00, 95% CI 0.00 to 0.00, 12 cases');
  });

  it('equivalent: only with a margin and the TOST interval strictly inside ±margin', () => {
    const base = ev({ meanDiff: 0.004, ciLow: -0.006, ciHigh: 0.014, ...NOT_SIG });
    const eq = { margin: 0.02, ciLow: -0.004, ciHigh: 0.012, ciLevel: 0.9, equivalent: true };
    const v = metricVerdict({ ...base, equivalence: eq });
    expect(v.chip).toBe('equivalent');
    expect(v.better).toBeUndefined();
    expect(v.sentence).toBe(
      `Model A and Model B are equivalent within ±0.02 on overlap: Dice +0.004 (90% CI ${MINUS}0.004 to +0.012), 50 cases.`,
    );
    expect(metricVerdict({ ...base, equivalence: { ...eq, ciHigh: 0.02 } }).chip).toBe('none');
    expect(metricVerdict({ ...base, equivalence: { ...eq, equivalent: false } }).chip).toBe('none');
    expect(metricVerdict({ ...base, equivalence: { ...eq, margin: 0 } }).chip).toBe('none');
  });

  it('equivalent and clearly different: names the better model, by less than the margin', () => {
    const v = metricVerdict(
      ev({
        a: 'nnUNet-3d',
        meanDiff: 0.035,
        ciLow: 0.026,
        ciHigh: 0.043,
        equivalence: { margin: 0.05, ciLow: 0.028, ciHigh: 0.041, ciLevel: 0.9, equivalent: true },
      }),
    );
    expect(v.chip).toBe('equivalent');
    expect(v.better).toBe('nnUNet-3d');
    expect(v.sentence).toBe('nnUNet-3d overlaps the reference better (Dice +0.035), but by less than the ±0.05 margin.');
  });

  it('a margin as wide as the whole range is not tested', () => {
    const e = ev({
      ...NOT_SIG,
      equivalence: { margin: 2, ciLow: NaN, ciHigh: NaN, ciLevel: 0.9, equivalent: false, beyondRange: true },
    });
    expect(metricVerdict(e).chip).toBe('none');
    expect(verdict([e]).notes).toContain('A margin of ±2 is as wide as the whole range (0 to 1), so equivalence was not tested.');
  });

  it('too few: counts paired cases, or patients when clustered', () => {
    const few = metricVerdict(ev({ n: 9, units: 9 }));
    expect(few.chip).toBe('too-few');
    expect(few.sentence).toBe('Too few cases to judge overlap: 9 paired cases; a verdict needs at least 10.');
    expect(metricVerdict(ev({ n: MIN_VERDICT_UNITS, units: MIN_VERDICT_UNITS })).chip).toBe('clear');
    const patients = metricVerdict(ev({ unit: 'patient', n: 24, units: 8 }));
    expect(patients.chip).toBe('too-few');
    expect(patients.sentence).toBe('Too few cases to judge overlap: 8 patients (24 cases); a verdict needs at least 10.');
    // 2 and 3 patients, however many cases.
    expect(metricVerdict(ev({ unit: 'patient', n: 20, units: 2 })).chip).toBe('too-few');
    expect(metricVerdict(ev({ unit: 'patient', n: 12, units: 3 })).chip).toBe('too-few');
  });

  it('too few: no test, one patient, no interval', () => {
    const nan = { meanDiff: NaN, ciLow: NaN, ciHigh: NaN };
    expect(metricVerdict(ev({ n: 1, units: 1, ...nan })).sentence).toBe('Too few cases to judge overlap: the models share 1 case.');
    expect(metricVerdict(ev({ n: 0, units: 0, ...nan })).sentence).toBe('Too few cases to judge overlap: the models share 0 cases.');
    expect(metricVerdict(ev({ unit: 'patient', n: 20, units: 1, ...nan })).sentence).toBe(
      'Too few cases to judge overlap: all 20 cases come from 1 patient.',
    );
    const v = metricVerdict(ev({ ciHigh: NaN }));
    expect(v.chip).toBe('too-few');
    expect(v.sentence).toBe('Too few cases to judge overlap: no interval could be computed.');
    expect(metricVerdict(ev({ ciLow: -Infinity })).chip).toBe('too-few');
  });

  it('a CI touching 0 exactly is not a clear difference', () => {
    expect(metricVerdict(ev({ ciLow: 0, ciHigh: 0.06, significant: false })).chip).toBe('none');
    expect(metricVerdict(ev({ ciLow: -0.06, ciHigh: 0, significant: false })).chip).toBe('none');
    expect(metricVerdict(ev({ ciLow: 0, ciHigh: 0.06, significant: true })).chip).toBe('none');
    expect(metricVerdict(ev({ ciLow: -0, ciHigh: 0.06, significant: true })).chip).toBe('none');
  });

  it('negative zero differences print as 0, with no sign', () => {
    const v = metricVerdict(ev({ meanDiff: -0, ciLow: -0.02, ciHigh: 0.02, significant: false, p: 1, pRaw: 1 }));
    expect(v.sentence).toContain('(Dice 0.00, 95% CI');
    expect(v.sentence).not.toContain(`${MINUS}0.00,`);
  });

  it('blames the correction only when the raw p was below α and the adjusted one is not', () => {
    const lost = metricVerdict(ev({ ciLow: -0.001, significant: false, p: 0.09, pRaw: 0.03, family: 3 }));
    expect(lost.chip).toBe('none');
    expect(lost.lostToCorrection).toBe(true);
    expect(lost.sentence).toContain('after correcting for 3 comparisons');
    expect(verdict([ev({ ciLow: -0.001, significant: false, p: 0.09, pRaw: 0.03, family: 3 })]).notes).toContain(
      'Before the correction p = 0.030; after it the difference is not clear.',
    );
    const plain = metricVerdict(ev({ ciLow: -0.001, significant: false, p: 0.2, pRaw: 0.07, family: 3 }));
    expect(plain.lostToCorrection).toBeUndefined();
    expect(plain.sentence).not.toContain('correcting');
    expect(
      metricVerdict(ev({ ciLow: -0.001, significant: false, p: 0.04, pRaw: 0.04, family: 3, correction: 'none' })).lostToCorrection,
    ).toBeUndefined();
  });

  it('a clear interval needs the corrected test to agree', () => {
    expect(metricVerdict(ev({ significant: false })).chip).toBe('none');
    expect(metricVerdict(ev({ significant: false, simultaneous: true, family: 3, ciLevel: 1 - 0.05 / 3 })).chip).toBe('none');
  });

  it('simultaneous: the chip follows Holm; an interval just reaching 0 is said', () => {
    const e = ev({ family: 3, ciLevel: 1 - 0.05 / 3, simultaneous: true, ciLow: -0.001, ciHigh: 0.06, p: 0.04, pRaw: 0.0134 });
    const v = verdict([e]);
    expect(v.chip).toBe('clear');
    expect(v.sentence).toBe(
      `Model A overlaps the reference better than Model B: Dice +0.040 (95% CI adjusted for 3 comparisons: ${MINUS}0.001 to +0.060).`,
    );
    expect(v.notes).toContain('Clear after Holm correction; the simultaneous interval just reaches 0.');
  });
});

describe('failed cases on distance measures', () => {
  /** One-sided failures; by default every one is a known empty prediction. */
  const failures = (failedA: number, failedB: number, both = 0, empty: { a: number; b: number } = { a: failedA, b: failedB }) => ({
    onlyA: 0,
    onlyB: 0,
    failed: failedA + failedB,
    failedA,
    failedB,
    both,
    emptyA: empty.a,
    emptyB: empty.b,
  });
  const missing = (failedA: number, failedB: number) => failures(failedA, failedB, 0, { a: 0, b: 0 });
  const g = { metric: HD95, a: 'A', b: 'B', n: 10, units: 10, meanDiff: -0.6, ciLow: -0.8, ciHigh: -0.4, dropped: failures(4, 0) };

  it('scenario G: A fails on 4 of 14 cases → not comparable, naming A', () => {
    const v = metricVerdict(ev(g));
    expect(v.chip).toBe('not-comparable');
    expect(v.better).toBeUndefined();
    expect(v.sentence).toBe('Not comparable on boundary error: A has no boundary on 4 of 14 cases (empty prediction).');
    expect(verdict([ev(g)]).caveats).toContain('4 cases left out of boundary error: no boundary for A on 4 cases (empty prediction).');
  });

  it('scenario G end to end, from the leaderboard', () => {
    const ids = Array.from({ length: 14 }, (_, i) => `c${i}`);
    const B = new Map(ids.map((id, i) => [id, 5.5 + ((i * 7) % 5) / 10]));
    const A = new Map(ids.map((id, i) => [id, i < 4 ? Infinity : 5 + ((i * 3) % 5) / 10]));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
      ],
      { higherIsBetter: false },
    );
    const c = lb.comparisons[0]!;
    expect(c.alignment.nonFiniteA).toHaveLength(4);
    // Scored in the app: A predicted nothing on those 4 cases.
    const emptyPrediction = (model: string, caseId: string) => model === 'A' && Number(caseId.slice(1)) < 4;
    const e = evidenceFromPair(c, { metric: HD95, alpha: 0.05, adjust: 'holm', family: 1, orient: { a: 'A', b: 'B' }, emptyPrediction });
    expect(e.dropped).toEqual({ onlyA: 0, onlyB: 0, failed: 4, failedA: 4, failedB: 0, both: 0, emptyA: 4, emptyB: 0 });
    expect(metricVerdict(e).chip).toBe('not-comparable');
    // Oriented the other way, the failing model is still the one named.
    const flipped = evidenceFromPair(c, { metric: HD95, alpha: 0.05, adjust: 'holm', family: 1, orient: { a: 'B', b: 'A' }, emptyPrediction });
    expect(flipped.dropped.failedB).toBe(4);
    expect(flipped.dropped.emptyB).toBe(4);
    expect(metricVerdict(flipped).sentence).toContain('A has no boundary on 4 of 14 cases');
    // Without knowing why the values are missing, they are only called missing.
    const unknown = evidenceFromPair(c, { metric: HD95, alpha: 0.05, adjust: 'holm', family: 1, orient: { a: 'A', b: 'B' } });
    expect(unknown.dropped).toEqual({ onlyA: 0, onlyB: 0, failed: 4, failedA: 4, failedB: 0, both: 0 });
    expect(metricVerdict(unknown).sentence).toBe('Not comparable on boundary error: HD95 missing for A on 4 of 14 cases.');
  });

  it('a few failures spread over both models are a note, not a caveat', () => {
    const v = verdict([ev({ metric: HD95, meanDiff: -2, ciLow: -3, ciHigh: -1, n: 49, units: 49, dropped: failures(1, 1) })]);
    expect(v.chip).toBe('clear');
    expect(v.caveats[0]).toBe(
      '2 cases left out of boundary error: no boundary for Model A on 1 case, Model B on 1 case (empty prediction).',
    );
  });

  it('two failures, both from one model, are not comparable even under 10%, from 2% of cases', () => {
    expect(metricVerdict(ev({ metric: HD95, n: 48, units: 48, dropped: failures(0, 2) })).chip).toBe('not-comparable');
    // 2 of 200 (1%): below the floor, a note only.
    const v = verdict([ev({ metric: HD95, n: 198, units: 198, dropped: failures(0, 2) })]);
    expect(v.chip).toBe('clear');
    expect(v.caveats[0]).toContain('no boundary for Model B on 2 cases');
    // 4 of 200 (2%): at the floor.
    expect(metricVerdict(ev({ metric: HD95, n: 196, units: 196, dropped: failures(0, 4) })).chip).toBe('not-comparable');
  });

  it('cases with no boundary for either model (empty references) are not failures', () => {
    // 6 lesion-negative cases out of 30: no model failed.
    const v = verdict([ev({ metric: HD95, meanDiff: -2, ciLow: -3, ciHigh: -1, n: 24, units: 24, dropped: failures(0, 0, 6) })]);
    expect(v.chip).toBe('clear');
    expect(v.caveats).toEqual([
      '6 cases left out of boundary error: no boundary for either model (for example an empty reference).',
    ]);
    // With 1 one-sided failure besides them, the share is 1 of 25, not 7 of 31.
    expect(metricVerdict(ev({ metric: HD95, n: 24, units: 24, dropped: failures(1, 0, 6) })).chip).toBe('clear');
  });

  it('empty references end to end: both models missing is counted apart', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `c${i}`);
    const A = new Map(ids.map((id, i) => [id, i < 6 ? NaN : 4 + ((i * 3) % 5) / 10]));
    const B = new Map(ids.map((id, i) => [id, i < 6 ? NaN : 6 + ((i * 7) % 5) / 10]));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
      ],
      { higherIsBetter: false },
    );
    const e = evidenceFromPair(lb.comparisons[0]!, { metric: HD95, alpha: 0.05, adjust: 'holm', family: 1, orient: { a: 'A', b: 'B' } });
    expect(e.dropped).toEqual({ onlyA: 0, onlyB: 0, failed: 0, failedA: 0, failedB: 0, both: 6 });
    expect(metricVerdict(e).chip).toBe('clear');
  });

  it('more than 10% failed from both models: not comparable, no one named', () => {
    const v = metricVerdict(ev({ metric: ASSD, n: 40, units: 40, dropped: failures(3, 3) }));
    expect(v.chip).toBe('not-comparable');
    expect(v.sentence).toBe('Not comparable on average boundary error: no boundary on 6 of 46 cases (empty prediction).');
  });

  it('Dice with missing values gets a note but no caveat chip', () => {
    const v = verdict([ev({ n: 40, units: 40, dropped: missing(6, 0) })]);
    expect(v.chip).toBe('clear');
    expect(v.caveats[0]).toBe('6 cases left out of overlap: Dice missing for Model A on 6 cases.');
    // Dice is never an "empty prediction" note, even when the data say so.
    expect(verdict([ev({ n: 40, units: 40, dropped: failures(6, 0) })]).caveats[0]).toBe(
      '6 cases left out of overlap: Dice missing for Model A on 6 cases.',
    );
  });

  it('issue 69: an imported HD95 that is only missing is never called an empty prediction', () => {
    // Beta has no HD95 on 5 of 15 cases, and Dice above 0.8 on them.
    const e = ev({ metric: HD95, a: 'Alpha', b: 'Beta', n: 10, units: 10, dropped: missing(0, 5) });
    const v = verdict([e]);
    // The rule is unchanged: 5 of 15 is more than 10%, so not comparable.
    expect(v.chip).toBe('not-comparable');
    expect(v.sentence).toBe('Not comparable on boundary error: HD95 missing for Beta on 5 of 15 cases.');
    expect(v.caveats).toEqual(['5 cases left out of boundary error: HD95 missing for Beta on 5 cases.']);
    expect([v.sentence, v.detail, ...v.caveats, ...v.notes].join(' ')).not.toContain('empty prediction');
    // A few missing values, spread over both models: a note, and still not "empty".
    const few = verdict([ev({ metric: HD95, meanDiff: -2, ciLow: -3, ciHigh: -1, n: 49, units: 49, dropped: missing(1, 1) })]);
    expect(few.chip).toBe('clear');
    expect(few.caveats).toEqual(['2 cases left out of boundary error: HD95 missing for Model A on 1 case, Model B on 1 case.']);
  });

  it('known empty predictions and missing values are said apart', () => {
    const v = verdict([ev({ metric: HD95, a: 'Alpha', b: 'Beta', n: 10, units: 10, dropped: failures(0, 5, 0, { a: 0, b: 2 }) })]);
    expect(v.chip).toBe('not-comparable');
    expect(v.sentence).toBe('Not comparable on boundary error: Beta has no HD95 on 5 of 15 cases (missing or empty prediction).');
    expect(v.caveats).toEqual([
      '2 cases left out of boundary error: no boundary for Beta on 2 cases (empty prediction).',
      '3 cases left out of boundary error: HD95 missing for Beta on 3 cases.',
    ]);
  });

  it('context rows get the caveat too, without mixing the verdict', () => {
    const v = verdict([ev(), ev({ ...g, a: 'Model A', b: 'Model B' })]);
    expect(v.perMetric[1]!.chip).toBe('not-comparable');
    expect(v.perMetric[1]!.role).toBe('context');
    expect(v.mixed).toBe(false);
    expect(v.caveats).toContain('4 cases left out of boundary error: no boundary for Model A on 4 cases (empty prediction).');
  });
});

describe('direction flips for lower-is-better measures', () => {
  it('a negative difference A − B on HD95 makes A better, printed with mm', () => {
    const v = metricVerdict(ev({ metric: HD95, meanA: 3.8, meanB: 6.1, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 }));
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
    const brier = metricVerdict(
      ev({ metric: metricInfo('brier', 'Brier score (per case)', false), meanDiff: -0.07, ciLow: -0.107, ciHigh: -0.033 }),
    );
    expect(brier.sentence).toMatch(/^Model A gives more accurate probabilities than Model B: Brier −0\.07/);
    const fm = metricVerdict(ev({ metric: metricInfo('fm:pope:accuracy', 'POPE · accuracy', true) }));
    expect(fm.sentence).toBe(
      'Model A scores higher on POPE · accuracy than Model B: +0.04 (95% CI +0.02 to +0.06) across 50 cases.',
    );
    const fmLow = metricVerdict(
      ev({ metric: metricInfo('fm:chair:chairi', 'CHAIR · chairi', false), meanDiff: -0.04, ciLow: -0.06, ciHigh: -0.02 }),
    );
    expect(fmLow.sentence).toMatch(/^Model A scores lower on CHAIR · chairi than Model B: −0\.04/);
  });
});

describe('verdict over several measures', () => {
  it('agreeing measures keep the primary sentence; roles are primary then context', () => {
    const v = verdict([ev(), ev({ metric: HD95, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 })]);
    expect(v.mixed).toBe(false);
    expect(v.sentence).toBe(v.perMetric[0]!.sentence);
    expect(v.perMetric.map((m) => m.role)).toEqual(['primary', 'context']);
    expect(v.notes).toContain('Other measures are context, not corrected for testing several measures.');
  });

  it('mixed results say which model is better where, and where there is no clear difference', () => {
    const v = verdict([
      ev({ a: 'B', b: 'A' }),
      ev({ a: 'B', b: 'A', metric: HD95, meanDiff: 0.4, ciLow: -0.5, ciHigh: 1.3, ...NOT_SIG }),
    ]);
    expect(v.mixed).toBe(true);
    expect(v.sentence).toBe('B is better on overlap; no clear difference on boundary error.');
  });

  it('conflicting winners are both named', () => {
    const v = verdict([
      ev(),
      ev({ metric: HD95, meanDiff: 2.3, ciLow: 1.5, ciHigh: 3.1 }),
      ev({ metric: ASSD, meanDiff: 0.1, ciLow: -0.2, ciHigh: 0.4, ...NOT_SIG }),
    ]);
    expect(v.sentence).toBe(
      'Model A is better on overlap; Model B is better on boundary error; no clear difference on average boundary error.',
    );
  });

  it('a primary with no clear difference and a clear secondary is mixed too', () => {
    const v = verdict([
      ev({ meanDiff: 0.001, ciLow: -0.01, ciHigh: 0.012, ...NOT_SIG }),
      ev({ metric: HD95, meanDiff: -2.3, ciLow: -3.1, ciHigh: -1.5 }),
    ]);
    expect(v.chip).toBe('none');
    expect(v.sentence).toBe('No clear difference on overlap; Model A is better on boundary error.');
  });

  it('an equivalent primary is named as such in a mixed sentence', () => {
    const v = verdict([
      ev({
        metric: HD95,
        meanDiff: -1.3,
        ciLow: -1.9,
        ciHigh: 0.7,
        ...NOT_SIG,
        equivalence: { margin: 5, ciLow: -1.8, ciHigh: 0.6, ciLevel: 0.9, equivalent: true },
      }),
      ev(),
      ev({ metric: ASSD, n: 3, units: 3 }),
    ]);
    expect(v.chip).toBe('equivalent');
    expect(v.sentence).toBe('Equivalent within ±5 mm on boundary error; Model A is better on overlap.');
  });

  it('too-few secondaries neither mix the verdict nor count as context', () => {
    const v = verdict([ev(), ev({ metric: HD95, n: 4, units: 4 })]);
    expect(v.mixed).toBe(false);
    expect(v.notes.join(' ')).not.toContain('Other measures');
  });

  it('a too-few primary sets the chip whatever the others say', () => {
    const v = verdict([ev({ n: 5, units: 5 }), ev({ metric: HD95 })]);
    expect(v.chip).toBe('too-few');
    expect(v.sentence).toMatch(/^Too few cases/);
    expect(v.detail).toBe('5 paired cases; a verdict needs at least 10 cases. The test result is under Details.');
    expect(v.notes).toContain('Not used for a verdict: Paired t-test on the same 50 cases, p = 0.001, α\u00a00.05.'.replace('50', '5'));
    expect(verdict([ev({ unit: 'patient', units: 5, n: 20 })]).detail).toBe(
      '5 patients (20 cases); a verdict needs at least 10 patients. The test result is under Details.',
    );
  });

  it('rejects an empty list', () => {
    expect(() => verdict([])).toThrow();
  });
});

describe('how we decided', () => {
  it('one line with the test, unit, correction, p and α', () => {
    expect(verdict([ev({ family: 3, p: 0.0042 })]).detail).toBe(
      'Paired t-test on the same 50 cases, Holm correction for 3 comparisons, p = 0.004, α 0.05.',
    );
    expect(verdict([ev({ unit: 'patient', units: 18, n: 24, family: 3, p: 0.0042 })]).detail).toBe(
      "Paired t-test on 18 patients' mean differences (24 cases), Holm correction for 3 comparisons, p = 0.004, α 0.05.",
    );
    expect(verdict([ev({ family: 3, correction: 'bh' })]).detail).toContain('Benjamini–Hochberg correction for 3');
    expect(verdict([ev({ family: 3, correction: 'none' })]).detail).toContain('no correction for 3 comparisons');
    expect(verdict([ev({ p: 0.00001 })]).detail).toContain('p < 0.001');
    expect(
      verdict([ev({ n: 1, units: 1, meanDiff: NaN, ciLow: NaN, ciHigh: NaN, reason: 'Only 1 case is shared.' })]).detail,
    ).toBe('No paired test ran: Only 1 case is shared.');
  });

  it('is at most 120 characters, shortening the correction then dropping p', () => {
    const long = verdict([ev({ unit: 'patient', units: 12345, n: 123456, family: 45, correction: 'bh', p: 0.0123 })]).detail;
    expect(long.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(long).toContain('correction for 45 comparisons');
  });

  it('notes: patients, the simultaneous interval, TOST, margins, uncorrected equivalence', () => {
    const p = verdict([ev({ unit: 'patient', units: 18, n: 24, ciLevel: 1 - 0.05 / 3, simultaneous: true, family: 3 })]);
    expect(p.notes).toContain('Cases of one patient are correlated, so each patient counts once; means weight patients equally.');
    expect(p.notes).toContain('Intervals are simultaneous 98.33% CIs (Bonferroni, 1 − α/3): together they cover all 3 differences.');
    expect(p.notes.join(' ')).not.toContain('false discovery rate');
    expect(p.notes.join(' ')).not.toContain('just reaches 0');
    const bh = verdict([ev({ ciLevel: 1 - 0.05 / 3, simultaneous: true, family: 3, correction: 'bh' })]);
    expect(bh.notes).toContain('Benjamini–Hochberg controls the false discovery rate; the chip uses it, the interval does not.');
    const eq = verdict([
      ev({
        ...NOT_SIG,
        meanDiff: 0.001,
        ciLow: -0.004,
        ciHigh: 0.006,
        family: 3,
        maxAbsDiff: 0.01,
        equivalence: { margin: 0.02, ciLow: -0.003, ciHigh: 0.005, ciLevel: 0.9, equivalent: true },
      }),
    ]);
    expect(eq.notes).toContain('Equivalence by two one-sided tests (TOST, 90% CI) with margin ±0.02.');
    expect(eq.notes).toContain('Equivalence is not corrected across pairs.');
    expect(eq.notes.join(' ')).toContain('wider than every single case’s difference');
  });

  it('notes cases scored by only one model', () => {
    const v = verdict([ev({ dropped: { onlyA: 2, onlyB: 1, failed: 0, failedA: 0, failedB: 0, both: 0 } })]);
    expect(v.caveats).toContain('3 cases scored by only one of the two models left out.');
    expect(v.notes.join(' ')).not.toContain('scored by only one');
  });
});

describe('copy length', () => {
  const longA = 'nnUNet-3d-fullres-ensemble-five-fold-v2.1';
  const longB = 'SegResNet-with-deep-supervision-and-tta';
  const cases: MetricEvidence[] = [
    ev(),
    ev({ a: longA, b: longB }),
    ev({
      a: longA,
      b: longB,
      unit: 'patient',
      units: 12345,
      metric: ASSD,
      meanDiff: -0.374,
      ciLow: -0.4704,
      ciHigh: -0.2679,
      n: 123456,
    }),
    ev({ a: longA, b: longB, significant: false, ciLow: -0.01, ciHigh: 0.03 }),
    ev({ a: longA, b: longB, significant: false, family: 12, p: 0.2, pRaw: 0.01, ciLow: -0.01, ciHigh: 0.03 }),
    ev({
      a: longA,
      b: longB,
      significant: false,
      equivalence: { margin: 0.025, ciLow: -0.0123, ciHigh: 0.0211, ciLevel: 0.9, equivalent: true },
      ciLow: -0.015,
      ciHigh: 0.024,
    }),
    ev({
      a: longA,
      b: longB,
      equivalence: { margin: 0.025, ciLow: 0.0123, ciHigh: 0.0211, ciLevel: 0.9, equivalent: true },
      ciLow: 0.01,
      ciHigh: 0.024,
    }),
    ev({ a: longA, b: longB, n: 3, units: 3 }),
    ev({ a: longA, b: longB, unit: 'patient', n: 123456, units: 3 }),
    ev({ a: longA, b: longB, metric: HD95, n: 10, units: 10, dropped: { onlyA: 0, onlyB: 0, failed: 4, failedA: 4, failedB: 0, both: 0 } }),
    ev({
      a: longA,
      b: longB,
      metric: metricInfo('fm:closed-vqa:exact-match-accuracy-long-name', 'Closed VQA · exact-match-accuracy-long-name', true),
    }),
  ];
  it.each(cases.map((c, i) => [i, c] as const))('sentence %i is at most 120 characters', (_, c) => {
    const s = metricVerdict(c).sentence;
    expect(s.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(s.endsWith('.') || s.endsWith('…')).toBe(true);
    expect(verdict([c]).detail.length).toBeLessThanOrEqual(MAX_SENTENCE);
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
  it('the chip labels are the spec words, plus the caveat', () => {
    expect(Object.values(CHIP_LABEL)).toEqual([
      'Clear difference',
      'No clear difference',
      'Equivalent within margin',
      'Too few cases',
      'Not comparable',
    ]);
  });
});

/** Three models on n cases: X ≫ Y ≈ Z on Dice. */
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
  it('orients the evidence and flips difference, interval and dropped counts with it', () => {
    const models = threeModels();
    models[1]!.values.set('extra', 0.7);
    const lb = pairedLeaderboard(models, { higherIsBetter: true });
    const c = findPair(lb, 'X@1', 'Y@1')!;
    const fam = familySize(lb);
    expect(fam).toBe(3);
    const xy = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: fam, orient: { a: 'X@1', b: 'Y@1' } });
    const yx = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: fam, orient: { a: 'Y@1', b: 'X@1' } });
    expect(xy.aId).toBe('X@1');
    expect(yx.aId).toBe('Y@1');
    expect(yx.meanDiff).toBeCloseTo(-xy.meanDiff, 12);
    expect(yx.ciLow).toBeCloseTo(-xy.ciHigh, 12);
    expect(yx.ciHigh).toBeCloseTo(-xy.ciLow, 12);
    expect(xy.dropped.onlyB).toBe(1);
    expect(yx.dropped.onlyA).toBe(1);
    expect(metricVerdict(xy).betterId).toBe('X@1');
    expect(metricVerdict(yx).betterId).toBe('X@1');
  });

  it('uses display names when they are unique', () => {
    const nameOf = displayNames(['nnUNet-3d@imported', 'UNet-baseline@imported']);
    expect(nameOf('nnUNet-3d@imported')).toBe('nnUNet-3d');
    expect(displayNames(['m@1', 'm@2'])('m@1')).toBe('m@1');
  });

  it('a pair with no shared cases gives too few, with the reason', () => {
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: new Map([['x', 1]]) },
        { id: 'B', values: new Map([['y', 1]]) },
      ],
      {},
    );
    const v = verdict([evidenceFromPair(lb.comparisons[0]!, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 0 })]);
    expect(v.chip).toBe('too-few');
    expect(v.detail).toMatch(/^No paired test ran/);
  });

  it('carries the TOST interval only with a margin, and none for a margin beyond the range', () => {
    const models = threeModels();
    const lb = pairedLeaderboard([models[1]!, models[2]!], { equivalenceMargin: 0.05 });
    const c = lb.comparisons[0]!;
    const withMargin = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1, margin: 0.05 });
    expect(withMargin.equivalence?.ciLevel).toBeCloseTo(0.9, 12);
    expect(metricVerdict(withMargin).chip).toBe('equivalent');
    expect(evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1 }).equivalence).toBeUndefined();
    const huge = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1, margin: 1 });
    expect(huge.equivalence?.beyondRange).toBe(true);
    expect(metricVerdict(huge).chip).not.toBe('equivalent');
  });

  it('a comparison without a test has no p and no interval', () => {
    const c: PairComparison = {
      a: 'A',
      b: 'B',
      alignment: { n: 1, onlyA: [], onlyB: [], nonFinite: [], nonFiniteA: [], nonFiniteB: [] },
      test: null,
      unit: 'case',
      units: 1,
      inference: null,
      maxAbsDiff: 0,
      pAdjusted: NaN,
      significant: false,
    } as unknown as PairComparison;
    const e = evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 0 });
    expect(Number.isNaN(e.ciLow)).toBe(true);
    expect(metricVerdict(e).chip).toBe('too-few');
  });

  it('headline pair: the two models, the top two, or the best other model against the baseline', () => {
    const lb = pairedLeaderboard(threeModels(), {});
    expect(headlinePair(lb, 'all-pairs')).toEqual({ a: 'X@1', b: lb.rows[1]!.id });
    const vs = pairedLeaderboard(threeModels(), { mode: 'vs-baseline', baseline: 'Z@1' });
    expect(headlinePair(vs, 'vs-baseline', 'Z@1')).toEqual({ a: 'X@1', b: 'Z@1' });
    expect(headlinePair(vs, 'vs-baseline', undefined)).toBeUndefined();
  });

  it('rank chips: Best, Best (tied), Similar and Worse against the top model; 3+ models, all pairs only', () => {
    const lb = pairedLeaderboard(threeModels(), {});
    const chips = rankChips(lb, 'all-pairs', { metric: DICE })!;
    expect(chips.get('X@1')).toBe('best');
    expect(chips.get('Y@1')).toBe('worse');
    expect(chips.get('Z@1')).toBe('worse');
    expect(rankChips(lb, 'vs-baseline', { metric: DICE })).toBeNull();
    expect(rankChips(pairedLeaderboard(threeModels().slice(0, 2), {}), 'all-pairs', { metric: DICE })).toBeNull();
    // Y and Z tie at the top; W is clearly worse.
    const yz = threeModels();
    const lbYz = pairedLeaderboard(
      [yz[1]!, yz[2]!, { id: 'W@1', values: new Map([...yz[1]!.values].map(([k, v]) => [k, v - 0.2])) }],
      {},
    );
    const c2 = rankChips(lbYz, 'all-pairs', { metric: DICE })!;
    expect(lbYz.rows.filter((r) => r.rank === 1)).toHaveLength(2);
    expect(c2.get(lbYz.rows[0]!.id)).toBe('best-tied');
    expect(c2.get(lbYz.rows[1]!.id)).toBe('best-tied');
    expect(c2.get('W@1')).toBe('worse');
    const small = pairedLeaderboard(threeModels(5), {});
    expect(rankChips(small, 'all-pairs', { metric: DICE })!.get(small.rows[1]!.id)).toBe('too-few');
  });

  it('no "Best" without evidence: the top row is Best only when some row is Worse (review of PR #90, H3)', () => {
    // 3 models on 6 cases: A looks far better, but 6 cases are under the minimum.
    const mk = (vals: number[]) => new Map(vals.map((v, i) => [`c${i}`, v]));
    const few = pairedLeaderboard(
      [
        { id: 'A', values: mk([0.9, 0.91, 0.92, 0.9, 0.91, 0.93]) },
        { id: 'B', values: mk([0.7, 0.72, 0.69, 0.71, 0.7, 0.72]) },
        { id: 'C', values: mk([0.69, 0.71, 0.7, 0.7, 0.69, 0.71]) },
      ],
      { mode: 'all-pairs', higherIsBetter: true, adjust: 'holm', alpha: 0.05 },
    );
    expect([...rankChips(few, 'all-pairs', { metric: DICE })!]).toEqual([
      ['A', 'too-few'],
      ['B', 'too-few'],
      ['C', 'too-few'],
    ]);
    // 3 indistinguishable models on 30 cases: the first is only "Top ranked".
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const noise = () => new Map(Array.from({ length: 30 }, (_, i) => [`c${i}`, 0.8 + 0.05 * rnd()]));
    const same = pairedLeaderboard([{ id: 'A', values: noise() }, { id: 'B', values: noise() }, { id: 'C', values: noise() }], {});
    const chips = rankChips(same, 'all-pairs', { metric: DICE })!;
    expect(chips.get(same.rows[0]!.id)).toBe('top');
    expect([...chips.values()].filter((c) => c === 'best' || c === 'best-tied')).toEqual([]);
    expect(chips.get(same.rows[1]!.id)).toBe('similar');
    expect(chips.get(same.rows[2]!.id)).toBe('similar');
  });

  const DICE_META = { key: 'dice', label: 'Dice', higherIsBetter: true, task: 'segmentation', perCase: true } as const;
  /** The answer the Summary would give for a leaderboard of these models (dice, all pairs, Holm). */
  const answerOf = (lb: ReturnType<typeof pairedLeaderboard>, clusterOf?: (id: string) => string | undefined) =>
    comparisonAnswer({
      records: [],
      lb,
      metric: 'dice',
      metricOptions: [DICE_META],
      models: lb.rows.map((r) => r.id),
      mode: 'all-pairs',
      baseline: lb.rows[0]!.id,
      adjust: 'holm',
      alpha: 0.05,
      margin: 0,
      ...(clusterOf ? { clusterOf } : {}),
    })!;
  /** The ranking never calls a model Best while the headline verdict names another better. */
  const agree = (lb: ReturnType<typeof pairedLeaderboard>, clusterOf?: (id: string) => string | undefined) => {
    const chips = rankChips(lb, 'all-pairs', { metric: DICE })!;
    const v = answerOf(lb, clusterOf).verdict.perMetric[0]!;
    const best = [...chips].filter(([, c]) => c === 'best' || c === 'best-tied').map(([id]) => id);
    if (v.chip === 'clear') for (const id of best) expect(id === v.betterId || chips.get(v.betterId!) === 'best-tied', id).toBe(true);
    if ([...chips.values()].includes('better')) expect(best).toEqual([]);
    return chips;
  };

  it('ranks by patient averages when clustered, so Best and the verdict agree (review of PR #90, N2)', () => {
    // 2 patients with 15 cases each favour A; 30 single-case patients favour B; C is far worse.
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const A = new Map<string, number>();
    const B = new Map<string, number>();
    const C = new Map<string, number>();
    const patient = new Map<string, string>();
    let k = 0;
    for (let p = 0; p < 32; p++) {
      for (let j = 0; j < (p < 2 ? 15 : 1); j++) {
        const id = `k${k++}`;
        const base = 0.8 + 0.02 * rnd();
        patient.set(id, `P${p}`);
        if (p < 2) {
          A.set(id, base + 0.1);
          B.set(id, base);
        } else {
          A.set(id, base);
          B.set(id, base + 0.04 + 0.003 * rnd());
        }
        C.set(id, base - 0.2 + 0.003 * rnd());
      }
    }
    const clusterOf = (id: string) => patient.get(id);
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
        { id: 'C', values: C },
      ],
      { higherIsBetter: true, clusterOf },
    );
    // Case means favour A; the tests weigh each of the 32 patients once, and favour B.
    expect(lb.rows[0]!.meanCommon).toBeLessThan(lb.rows[1]!.meanCommon);
    expect(lb.orderUnit).toBe('patient');
    expect(lb.rows.map((r) => r.id)).toEqual(['B', 'A', 'C']);
    const chips = agree(lb, clusterOf);
    expect([...chips]).toEqual([
      ['B', 'best'],
      ['A', 'worse'],
      ['C', 'worse'],
    ]);
    expect(answerOf(lb, clusterOf).verdict.perMetric[0]!.betterId).toBe('B');
  });

  it('a row clearly better than #1 on the cases the two share: Better than #1, and no Best', () => {
    // On the 12 cases all three share A is ahead; on the 42 that A and B share, B is clearly better.
    const A = new Map<string, number>();
    const B = new Map<string, number>();
    const C = new Map<string, number>();
    for (let i = 0; i < 12; i++) {
      A.set(`s${i}`, 0.9 + 0.002 * (i % 3));
      B.set(`s${i}`, 0.85 + 0.002 * (i % 4));
      C.set(`s${i}`, 0.5 + 0.002 * (i % 5));
    }
    for (let i = 0; i < 30; i++) {
      A.set(`o${i}`, 0.6 + 0.002 * (i % 3));
      B.set(`o${i}`, 0.9 + 0.002 * (i % 4));
    }
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
        { id: 'C', values: C },
      ],
      {},
    );
    expect(lb.rows[0]!.id).toBe('A');
    const chips = agree(lb);
    expect(chips.get('A')).toBe('top');
    expect(chips.get('B')).toBe('better');
    expect(chips.get('C')).toBe('worse');
    const r = ranking(lb, 'all-pairs', DICE_META, 0)!;
    expect(r.contradicted).toBe(true);
  });

  it('a few shared cases never set the order: a model with too few is left out of them and listed last (review of PR #90, round 3)', () => {
    // B has only 6 cases, and on those C beats A; on their 30 shared cases A is clearly better.
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const base = Array.from({ length: 30 }, () => 0.8 + 0.05 * rnd());
    const A = new Map(base.map((v, i) => [`c${i}`, (i < 6 ? v - 0.02 : v + 0.05) + 0.003 * rnd()]));
    const C = new Map(base.map((v, i) => [`c${i}`, v + 0.003 * rnd()]));
    const B = new Map(base.slice(0, 6).map((v, i) => [`c${i}`, v - 0.1]));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
        { id: 'C', values: C },
      ],
      {},
    );
    expect(lb.unordered).toEqual(['B']);
    expect(lb.commonCases).toBe(30);
    expect(lb.rows.map((r) => r.id)).toEqual(['A', 'C', 'B']);
    expect(lb.rows[2]).toMatchObject({ unordered: true, meanOrder: lb.rows[2]!.mean });
    const chips = agree(lb);
    expect([...chips]).toEqual([
      ['A', 'top'],
      ['C', 'worse'],
      ['B', 'too-few'],
    ]);
    // With every model on enough shared cases, nobody is left out.
    expect(pairedLeaderboard([{ id: 'A', values: A }, { id: 'C', values: C }, { id: 'B2', values: C }], {}).unordered).toEqual([]);
  });

  it('the headline pair is #1 against the next row the ranking can judge (review of PR #90, round 3)', () => {
    // HD95 (lower is better). B is second on the shared cases but has no value on 20 of A's 50
    // cases, so it is "Not comparable" against A; C is judged, and the verdict is about A and C.
    const HD95 = metricInfo('hd95', 'HD95', false);
    const A = new Map<string, number>();
    const B = new Map<string, number>();
    const C = new Map<string, number>();
    for (let i = 0; i < 50; i++) {
      A.set(`c${i}`, 3 + 0.01 * (i % 5));
      B.set(`c${i}`, i < 30 ? 3.2 + 0.01 * (i % 3) : NaN);
      C.set(`c${i}`, 5 + 0.01 * (i % 4));
    }
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
        { id: 'C', values: C },
      ],
      { higherIsBetter: false },
    );
    expect(lb.rows.map((r) => r.id)).toEqual(['A', 'B', 'C']);
    const chips = rankChips(lb, 'all-pairs', { metric: HD95 })!;
    expect(chips.get('B')).toBe('not-comparable');
    expect(chips.get('C')).toBe('worse');
    expect(headlinePair(lb, 'all-pairs', undefined, { metric: HD95 })).toEqual({ a: 'A', b: 'C' });
    // Without the rules, or when no row can be judged, it is the first two rows.
    expect(headlinePair(lb, 'all-pairs')).toEqual({ a: 'A', b: 'B' });
  });

  it('Best needs every other row settled, and a test on too few units places no model (review of PR #90)', () => {
    // A on 30 cases, B on 6 of them, C clearly worse.
    const A = new Map<string, number>();
    const B = new Map<string, number>();
    const C = new Map<string, number>();
    for (let i = 0; i < 30; i++) {
      A.set(`c${i}`, 0.9 + 0.003 * (i % 3));
      C.set(`c${i}`, 0.7 + 0.003 * (i % 4));
      if (i < 6) B.set(`c${i}`, 0.6 + 0.003 * (i % 2));
    }
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
        { id: 'C', values: C },
      ],
      {},
    );
    // The 6-case test against A is never what places B: no test on fewer than 10 units moves a model down.
    expect(findPair(lb, 'A', 'B')!.units).toBe(6);
    const chips = agree(lb);
    expect(chips.get('A')).toBe('top');
    expect(chips.get('B')).toBe('too-few');
    expect(chips.get('C')).toBe('worse');
    // In the Summary's ranking B is not ranked and goes last; C is second.
    const r = ranking(lb, 'all-pairs', DICE_META, 0)!;
    expect(r.rows.map((x) => [x.id, x.rank, x.chip])).toEqual([
      ['A', 1, 'top'],
      ['C', 2, 'worse'],
      ['B', null, 'too-few'],
    ]);
  });
});

// --- null simulation: clustered data (review of PR #63, H1) ---------------------------

function gauss(r: () => number): number {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

/**
 * Null runs (no model is better): `patients` × `per` cases with a patient × model
 * effect at intra-patient correlation `icc`. Returns the share of runs where any
 * pair is marked significant, and where any pair gets "Clear difference".
 */
function nullRates(nModels: number, patients: number, per: number, icc: number, reps: number, seed: number) {
  const r = mulberry32(seed);
  let sig = 0;
  let clear = 0;
  for (let rep = 0; rep < reps; rep++) {
    const models = Array.from({ length: nModels }, (_, m) => ({ id: `M${m}`, values: new Map<string, number>() }));
    const cl: Record<string, string> = {};
    for (let p = 0; p < patients; p++) {
      const caseBase = Array.from({ length: per }, () => 0.8 + 0.05 * gauss(r));
      const pe = models.map(() => Math.sqrt(icc) * 0.03 * gauss(r));
      for (let k = 0; k < per; k++) {
        const id = `p${p}c${k}`;
        cl[id] = `P${p}`;
        models.forEach((m, mi) => m.values.set(id, caseBase[k]! + pe[mi]! + Math.sqrt(1 - icc) * 0.03 * gauss(r)));
      }
    }
    const lb = pairedLeaderboard(models, { clusterOf: (id) => cl[id], bootstrap: { seed: rep + 1, samples: 50 } });
    const fam = familySize(lb);
    const anySig = lb.comparisons.some((c) => c.significant);
    const anyClear = lb.comparisons.some(
      (c) => metricVerdict(evidenceFromPair(c, { metric: DICE, alpha: 0.05, adjust: 'holm', family: fam })).chip === 'clear',
    );
    // Rank, significance mark and chip read the same test.
    expect(lb.comparisons.every((c) => c.unit === 'patient' && c.units === patients)).toBe(true);
    if (lb.rows.some((row) => row.rank > 1)) expect(anySig).toBe(true);
    if (anyClear) expect(anySig).toBe(true);
    if (anySig) sig++;
    if (anyClear) clear++;
  }
  return { sig: sig / reps, clear: clear / reps };
}

describe('null simulation with several cases per patient', () => {
  // The case-level test gave 31% significant and 14% "clear" for 6 × 4 with 2 models,
  // and 43% / 21% for 12 × 4 with 3 models (review of PR #63).
  it('6 patients × 4 cases, ICC 0.8, 2 models: significance marks stay near α; never clear', () => {
    const { sig, clear } = nullRates(2, 6, 4, 0.8, 400, 13);
    expect(sig).toBeLessThanOrEqual(0.07);
    expect(clear).toBe(0);
  });
  it('6 patients × 4 cases, ICC 0.8, 3 models: family-wise marks stay near α', () => {
    const { sig, clear } = nullRates(3, 6, 4, 0.8, 400, 14);
    expect(sig).toBeLessThanOrEqual(0.07);
    expect(clear).toBe(0);
  });
  it('12 patients × 4 cases, ICC 0.8, 2 models: false "clear" stays near α', () => {
    expect(nullRates(2, 12, 4, 0.8, 400, 12).clear).toBeLessThanOrEqual(0.07);
  });
  it('12 patients × 4 cases, ICC 0.8, 3 models: family-wise false "clear" stays near α', () => {
    expect(nullRates(3, 12, 4, 0.8, 400, 15).clear).toBeLessThanOrEqual(0.07);
  });
  it('2 and 3 patients: too few, however many cases', () => {
    for (const patients of [2, 3]) {
      const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);
      const pat = (id: string) => `P${Number(id.slice(1)) % patients}`;
      const lb = pairedLeaderboard(
        [
          { id: 'A', values: new Map(ids.map((id, i) => [id, 0.88 + (i % 5) / 500])) },
          { id: 'B', values: new Map(ids.map((id, i) => [id, 0.85 + (i % 7) / 500])) },
        ],
        { clusterOf: pat },
      );
      const v = verdict([evidenceFromPair(lb.comparisons[0]!, { metric: DICE, alpha: 0.05, adjust: 'holm', family: 1 })]);
      expect(v.chip).toBe('too-few');
      expect(v.sentence).toBe(`Too few cases to judge overlap: ${patients} patients (20 cases); a verdict needs at least 10.`);
    }
  });
});

// --- the bundled example ------------------------------------------------------------

async function exampleRecords() {
  const f = exampleResultsFile('segmentation');
  const rows = await parseSegResultsFile(f.name, f.bytes);
  return segRowsToRecords(rows, { profileId: 'p', appVersion: 't', datasetName: f.name, createdAt: '2026-01-01T00:00:00Z' });
}

function answerFor(
  records: Awaited<ReturnType<typeof exampleRecords>>,
  metric: 'dice' | 'hd95' | 'assd',
  opts: { margin?: number; mode?: 'all-pairs' | 'vs-baseline'; baseline?: string } = {},
) {
  const margin = opts.margin ?? 0;
  const mode = opts.mode ?? 'all-pairs';
  const options = compareMetricsFor(records);
  const info = options.find((m) => m.key === metric)!;
  const maps = metricMapsByModel(records, metric);
  const models = [...maps.keys()].sort();
  const clusterOf = patientOfCase(records);
  const baseline = opts.baseline ?? models[0]!;
  const lb = pairedLeaderboard(
    models.map((id) => ({ id, values: maps.get(id)! })),
    { mode, baseline, higherIsBetter: info.higherIsBetter, equivalenceMargin: margin, clusterOf, bootstrap: { seed: 20240501 } },
  );
  const answer = comparisonAnswer({
    records,
    lb,
    metric,
    metricOptions: options,
    models,
    mode,
    baseline,
    adjust: 'holm',
    alpha: 0.05,
    margin,
    clusterOf,
  })!;
  return { lb, clusterOf, maps, answer };
}

describe('the bundled example pair', () => {
  it('headline measures: the selected one first, IoU left out', async () => {
    const options = compareMetricsFor(await exampleRecords());
    expect(headlineMetrics(options, 'dice').map((m) => m.key)).toEqual(['dice', 'hd95', 'assd']);
    expect(headlineMetrics(options, 'hd95').map((m) => m.key)).toEqual(['hd95', 'dice', 'assd']);
    expect(headlineMetrics(options, 'iou').map((m) => m.key)).toEqual(['iou', 'dice', 'hd95', 'assd']);
    expect(headlineMetrics(options, 'auroc')).toEqual([]);
  });

  it('Dice: clear for nnUNet-3d on 18 patients’ mean differences, matching an independent t-test', async () => {
    const { lb, clusterOf, maps, answer } = answerFor(await exampleRecords(), 'dice');
    const c = lb.comparisons[0]!;
    expect(c.unit).toBe('patient');
    expect(c.units).toBe(18);
    // Independent check: average each patient's cases, then a paired t-test.
    const a = maps.get('nnUNet-3d@imported')!;
    const b = maps.get('UNet-baseline@imported')!;
    const byP = new Map<string, [number[], number[]]>();
    for (const [id, va] of a) {
      const vb = b.get(id);
      if (vb === undefined || !Number.isFinite(va) || !Number.isFinite(vb)) continue;
      const p = clusterOf(id)!;
      const e = byP.get(p) ?? [[], []];
      e[0].push(va);
      e[1].push(vb);
      byP.set(p, e);
    }
    const avg = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    const ref = pairedTTest(
      [...byP.values()].map(([x]) => avg(x)),
      [...byP.values()].map(([, y]) => avg(y)),
    );
    expect(byP.size).toBe(18);
    const e = answer.verdict.perMetric[0]!.evidence;
    expect(e.meanDiff).toBeCloseTo(ref.meanDiff, 12);
    expect(e.ciLow).toBeCloseTo(ref.ciLow, 12);
    expect(e.ciHigh).toBeCloseTo(ref.ciHigh, 12);
    expect(answer.verdict.chip).toBe('clear');
    expect(answer.names).toEqual({ a: 'nnUNet-3d', b: 'UNet-baseline' });
    const d = decimalsFor(2, ref.ciLow, ref.ciHigh, true);
    expect(answer.verdict.sentence).toBe(
      `nnUNet-3d overlaps the reference better than UNet-baseline: Dice ${signed(ref.meanDiff, d)} (95% CI ${signed(ref.ciLow, d)} to ${signed(ref.ciHigh, d)}) across 18 patients.`,
    );
    expect(answer.verdict.detail).toBe("Paired t-test on 18 patients' mean differences (24 cases), p < 0.001, α 0.05.");
  });

  it('HD95 as the selected measure: the sentence flips to boundary error', async () => {
    const { answer } = answerFor(await exampleRecords(), 'hd95');
    expect(answer.verdict.perMetric[0]!.metric.key).toBe('hd95');
    expect(answer.verdict.sentence).toMatch(
      /^nnUNet-3d has a smaller boundary error than UNet-baseline: HD95 −\d+\.\d+ mm \(95% CI −\d+\.\d+ to −\d+\.\d+\) across 18 patients\.$/,
    );
  });

  it('a margin on Dice applies to Dice only; equivalent and different names the better model', async () => {
    const { answer } = answerFor(await exampleRecords(), 'dice', { margin: 0.05 });
    expect(answer.verdict.perMetric[0]!.evidence.equivalence?.margin).toBe(0.05);
    expect(answer.verdict.perMetric[1]!.evidence.equivalence).toBeUndefined();
    expect(answer.verdict.chip).toBe('equivalent');
    expect(answer.verdict.sentence).toMatch(
      /^nnUNet-3d overlaps the reference better \(Dice \+0\.0\d+\), but by less than the ±0\.05 margin\.$/,
    );
  });

  it('vs-baseline HD95 with the baseline best: the table and the sentence both read better − worse', async () => {
    const records = await exampleRecords();
    // nnUNet-3d, the better model, is the baseline here.
    const { answer } = answerFor(records, 'hd95', { mode: 'vs-baseline', baseline: 'nnUNet-3d@imported' });
    expect(answer.pair).toEqual({ a: 'nnUNet-3d@imported', b: 'UNet-baseline@imported' });
    const e = answer.verdict.perMetric[0]!.evidence;
    // HD95 is lower-is-better, so better − worse is negative, in the table as in the sentence.
    expect(e.meanDiff).toBeLessThan(0);
    expect(answer.verdict.sentence).toMatch(/^nnUNet-3d has a smaller boundary error than UNet-baseline: HD95 −/);
    expect(answerReport(answer).head[3]).toBe('Difference (nnUNet-3d − UNet-baseline)');
  });

  it('the answer goes into the exported report', async () => {
    const { answer } = answerFor(await exampleRecords(), 'dice');
    const rep = answerReport(answer);
    expect(rep.head[1]).toBe('nnUNet-3d (patient mean)');
    expect(rep.head[3]).toBe('Difference (nnUNet-3d − UNet-baseline)');
    expect(rep.rows[0]![4]).toBe('Clear difference (decides)');
    expect(rep.rows[1]![4]).toMatch(/\(context\)$/);
    const html = generateHtmlReport({ profileName: 'p', generatedAt: 'now', records: [], summary: [], verdict: rep });
    expect(html).toContain('Answer');
    expect(html).toContain('nnUNet-3d overlaps the reference better than UNet-baseline');
    expect(html).toContain('Paired t-test on 18 patients');
  });
});

describe('three models and the context line', () => {
  const opts: CompareMetricInfo[] = [{ key: 'dice', label: 'Dice', higherIsBetter: true, task: 'segmentation', perCase: true }];
  const input = (mode: 'all-pairs' | 'vs-baseline', baseline: string) => {
    const models = threeModels();
    const lb = pairedLeaderboard(models, { mode, baseline });
    return comparisonAnswer({
      records: [],
      lb,
      metric: 'dice',
      metricOptions: opts,
      models: models.map((m) => m.id),
      mode,
      baseline,
      adjust: 'holm',
      alpha: 0.05,
      margin: 0,
    })!;
  };
  it('all pairs: top two', () => {
    expect(input('all-pairs', 'X@1').context).toBe('Top two of 3 models; the ranking is below.');
  });
  it('vs-baseline: says when the baseline ranks first, and the better model still goes first', () => {
    const best = input('vs-baseline', 'X@1');
    expect(best.context).toBe('The best other model of 3 against the baseline, which ranks first.');
    expect(best.pair.a).toBe('X@1');
    expect(best.verdict.perMetric[0]!.evidence.meanDiff).toBeGreaterThan(0);
    expect(input('vs-baseline', 'Z@1').context).toBe('The best non-baseline model of 3 against the baseline.');
  });
});

describe('scenario E: the ranking never contradicts a pairwise verdict', () => {
  it('a model clearly better than the leader on shared cases ties at rank 1', () => {
    // A has a high mean on cases B lacks; on the cases they share, B is clearly better.
    const shared = Array.from({ length: 50 }, (_, i) => `s${i}`);
    const A = new Map(shared.map((id, i) => [id, 0.7 + ((i * 7) % 10) / 1000]));
    for (let i = 0; i < 30; i++) A.set(`x${i}`, 0.99);
    const B = new Map(shared.map((id, i) => [id, 0.75 + ((i * 3) % 10) / 1000]));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: A },
        { id: 'B', values: B },
      ],
      {},
    );
    const c = lb.comparisons[0]!;
    expect(c.significant).toBe(true);
    expect(lb.rows.find((r) => r.id === 'B')!.rank).toBe(1);
  });
});

describe('ranking order and the patient-mean verdict', () => {
  it('the ranking orders by patient averages, as the test weighs them, so it and the verdict agree', () => {
    // P0 has 100 cases where A is far better; 30 single-case patients where B is a little better.
    const A = new Map<string, number>();
    const B = new Map<string, number>();
    const patient: Record<string, string> = {};
    for (let i = 0; i < 100; i++) {
      A.set(`p0c${i}`, 0.9);
      B.set(`p0c${i}`, 0.5);
      patient[`p0c${i}`] = 'P0';
    }
    for (let p = 1; p <= 30; p++) {
      A.set(`p${p}`, 0.8 + (p % 3) / 1000);
      B.set(`p${p}`, 0.85 + (p % 4) / 1000);
      patient[`p${p}`] = `P${p}`;
    }
    const clusterOf = (id: string) => patient[id];
    const models = [
      { id: 'A', values: A },
      { id: 'B', values: B },
    ];
    const lb = pairedLeaderboard(models, { clusterOf });
    // Case means favour A (100 of P0's cases); each patient weighted once, B is ahead.
    expect(lb.orderUnit).toBe('patient');
    expect(lb.orderUnits).toBe(31);
    expect(lb.rows[0]!.id).toBe('B');
    expect(lb.rows[0]!.meanCommon).toBeLessThan(lb.rows[1]!.meanCommon);
    const answer = comparisonAnswer({
      records: [],
      lb,
      metric: 'dice',
      metricOptions: [{ key: 'dice', label: 'Dice', higherIsBetter: true, task: 'segmentation', perCase: true }],
      models: ['A', 'B'],
      mode: 'all-pairs',
      baseline: 'A',
      adjust: 'holm',
      alpha: 0.05,
      margin: 0,
      clusterOf,
    })!;
    expect(answer.verdict.chip).toBe('clear');
    expect(answer.pair.a).toBe('B');
    expect(answer.verdict.notes.some((n) => n.startsWith('The ranking orders'))).toBe(false);
  });
});

describe('why no verdict (issue 74)', () => {
  it('too few cases: the reason, not the p-value, next to the chip; the test stays in the notes', () => {
    const v = verdict([ev({ n: 8, units: 8, p: 0.00001, pRaw: 0.00001 })]);
    expect(v.chip).toBe('too-few');
    expect(v.detailLabel).toBe('Why no verdict');
    expect(v.detail).toBe('8 paired cases; a verdict needs at least 10 cases. The test result is under Details.');
    expect(v.detail).not.toMatch(/p [<=]/);
    expect(v.notes).toContain('Not used for a verdict: Paired t-test on the same 8 cases, p < 0.001, α 0.05.');
  });

  it('too few patients says patients', () => {
    const v = verdict([ev({ unit: 'patient', units: 2, n: 20 })]);
    expect(v.detail).toBe('2 patients (20 cases); a verdict needs at least 10 patients. The test result is under Details.');
  });

  it('not comparable: why, without a p-value', () => {
    const v = verdict([
      ev({ metric: metricInfo('hd95', 'HD95', false), a: 'Alpha', b: 'Beta', n: 10, units: 10, p: 0.0001, dropped: { onlyA: 0, onlyB: 0, failed: 5, failedA: 0, failedB: 5, both: 0 } }),
    ]);
    expect(v.chip).toBe('not-comparable');
    expect(v.detailLabel).toBe('Why no verdict');
    expect(v.detail).toBe(
      '5 of 15 cases have no HD95 for one model; leaving them out could bias the comparison. The test result is under Details.',
    );
    expect(v.detail.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(v.notes.some((n) => n.startsWith('Not used for a verdict: Paired t-test'))).toBe(true);
  });

  it('a verdict keeps "How we decided" with the test', () => {
    const v = verdict([ev()]);
    expect(v.detailLabel).toBe('How we decided');
    expect(v.detail).toBe('Paired t-test on the same 50 cases, p = 0.001, α 0.05.');
    expect(v.notes.join(' ')).not.toContain('Not used for a verdict');
  });

  it('a clear difference says it is not necessarily large enough to matter', () => {
    expect(verdict([ev()]).notes).toContain(
      'Clear means unlikely to be chance, not necessarily large enough to matter. Options › Equivalence margin tests that.',
    );
    expect(verdict([ev(NOT_SIG)]).notes.join(' ')).not.toContain('Clear means');
  });
});

describe('imported files with missing values (issues 69 and 70)', () => {
  /** 2 models × 15 cases, synthetic. `cell(model, i)` gives the dice and hd95 cells. */
  function csv(cell: (model: 'Alpha' | 'Beta', i: number) => [string, string]): string {
    const lines = ['caseId,model,dice,hd95'];
    for (let i = 0; i < 15; i++) {
      for (const m of ['Alpha', 'Beta'] as const) lines.push(`c${i},${m},${cell(m, i).join(',')}`);
    }
    return lines.join('\n');
  }
  const good = (m: 'Alpha' | 'Beta', i: number): [string, string] => [
    (m === 'Alpha' ? 0.88 + (i % 4) * 0.01 : 0.83 + (i % 3) * 0.01).toFixed(3),
    (m === 'Alpha' ? 7 + (i % 5) * 0.2 : 9 + (i % 4) * 0.25).toFixed(2),
  ];
  const recordsOf = (text: string) =>
    segRowsToRecords(parseSegResultsCsv(text), { profileId: 'p', appVersion: 't', datasetName: 'x.csv', createdAt: '2026-01-01T00:00:00Z' });

  it('a missing HD95 with Dice above 0.8 is "missing", not an empty prediction', () => {
    const records = recordsOf(csv((m, i) => (m === 'Beta' && i % 3 === 0 ? [good(m, i)[0], 'NaN'] : good(m, i))));
    const dice = answerFor(records, 'dice').answer.verdict;
    expect(dice.caveats).toEqual(['5 cases left out of boundary error: HD95 missing for Beta on 5 cases.']);
    const hd = answerFor(records, 'hd95').answer.verdict;
    expect(hd.chip).toBe('not-comparable');
    expect(hd.sentence).toBe('Not comparable on boundary error: HD95 missing for Beta on 5 of 15 cases.');
    expect(hd.detailLabel).toBe('Why no verdict');
    expect([hd.sentence, hd.detail, ...hd.caveats, ...hd.notes].join(' ')).not.toContain('empty prediction');
  });

  it('Dice 0 with no HD95 is an empty prediction', () => {
    const records = recordsOf(csv((m, i) => (m === 'Beta' && i % 3 === 0 ? ['0', 'inf'] : good(m, i))));
    const hd = answerFor(records, 'hd95').answer.verdict;
    expect(hd.sentence).toBe('Not comparable on boundary error: Beta has no boundary on 5 of 15 cases (empty prediction).');
  });

  it('"inf" HD95 with Dice above 0.8 is missing too', () => {
    const records = recordsOf(csv((m, i) => (m === 'Beta' && i % 3 === 0 ? [good(m, i)[0], 'inf'] : good(m, i))));
    expect(answerFor(records, 'hd95').answer.verdict.sentence).toBe(
      'Not comparable on boundary error: HD95 missing for Beta on 5 of 15 cases.',
    );
  });

  it('NaN Dice cells are imported as missing and left out of overlap only', () => {
    const records = recordsOf(csv((m, i) => ((m === 'Beta' && i === 3) || (m === 'Alpha' && i === 8) ? ['NaN', good(m, i)[1]] : good(m, i))));
    expect(records).toHaveLength(30);
    const v = answerFor(records, 'dice').answer.verdict;
    expect(v.perMetric[0]!.evidence.n).toBe(13);
    // Dice is not a distance: missing values are noted, the verdict stands.
    expect(v.chip).toBe('clear');
    expect(v.caveats).toContain('2 cases left out of overlap: Dice missing for Alpha on 1 case, Beta on 1 case.');
    // HD95 still uses all 15 cases.
    expect(v.perMetric[1]!.evidence.n).toBe(15);
  });

  it('app-scored runs: nothing predicted is an empty prediction, by voxel count', () => {
    const records = recordsOf(csv((m, i) => (m === 'Beta' && i % 3 === 0 ? [good(m, i)[0], ''] : good(m, i)))).map((r) =>
      r.model.name === 'Beta' && Number(r.case.caseId.slice(1)) % 3 === 0
        ? { ...r, segmentation: r.segmentation!.map((s) => ({ ...s, predVoxels: 0, refVoxels: 500 })) }
        : { ...r, segmentation: r.segmentation!.map((s) => ({ ...s, predVoxels: 400, refVoxels: 500 })) },
    );
    expect(answerFor(records, 'hd95').answer.verdict.sentence).toBe(
      'Not comparable on boundary error: Beta has no boundary on 5 of 15 cases (empty prediction).',
    );
  });
});
