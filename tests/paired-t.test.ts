/**
 * Paired t, TOST, multiplicity adjustment and the paired leaderboard.
 *
 * Reference values were generated with SciPy 1.18.1 / statsmodels 0.15.0:
 *   scipy.stats.ttest_rel(a, b[, alternative]) (+ .confidence_interval(0.95))
 *   scipy.stats.t.ppf(p, df)
 *   statsmodels.stats.weightstats.ttost_paired(a, b, low, upp)
 *   statsmodels.stats.multitest.multipletests(p, method='holm' | 'fdr_bh')
 * d_z = mean(d)/sd(d); g_av = mean(d)/((sd_a+sd_b)/2) · (1 − 3/(4·2n − 9)) (Lakens 2013).
 */

import { describe, expect, it } from 'vitest';
import {
  alignByCase,
  betterOf,
  bhAdjust,
  holmAdjust,
  nonInferiorityPaired,
  pairedLeaderboard,
  pairedTTest,
  studentTQuantile,
  tostPaired,
} from '../src/lib/stats/paired-t';

const A = [0.91, 0.88, 0.79, 0.85, 0.93, 0.81, 0.77, 0.9, 0.86, 0.84];
const B = [0.85, 0.86, 0.8, 0.79, 0.88, 0.78, 0.75, 0.86, 0.8, 0.83];

describe('studentTQuantile', () => {
  it.each([
    [0.975, 9, 2.262157162798205],
    [0.975, 2, 4.302652729749462],
    [0.95, 30, 1.697260886593957],
    [0.995, 4, 4.604094871349992],
    [0.025, 9, -2.2621571627982053],
    [0.9, 1, 3.0776835371752544],
  ])('t.ppf(%f, %i) matches SciPy', (p, df, ref) => {
    expect(studentTQuantile(p, df)).toBeCloseTo(ref, 9);
  });
  it('is 0 at the median and rejects p outside (0,1)', () => {
    expect(studentTQuantile(0.5, 5)).toBe(0);
    expect(() => studentTQuantile(0, 5)).toThrow();
    expect(() => studentTQuantile(1, 5)).toThrow();
  });
});

describe('pairedTTest', () => {
  const r = pairedTTest(A, B);
  it('matches scipy.stats.ttest_rel', () => {
    expect(r.n).toBe(10);
    expect(r.df).toBe(9);
    expect(r.meanDiff).toBeCloseTo(0.034, 12);
    expect(r.sdDiff).toBeCloseTo(0.02412928142780514, 12);
    expect(r.t).toBeCloseTo(4.455890688971295, 9);
    expect(r.pTwoSided).toBeCloseTo(0.0015866398632471631, 10);
    expect(r.pGreater).toBeCloseTo(0.0007933199316235816, 10);
    expect(r.pLess).toBeCloseTo(0.9992066800683764, 10);
    expect(r.ciLow).toBeCloseTo(0.016738951894509902, 9);
    expect(r.ciHigh).toBeCloseTo(0.05126104810549012, 9);
    expect(r.significant).toBe(true);
  });
  it('reports Cohen d_z and Hedges g_av', () => {
    expect(r.dz).toBeCloseTo(1.4090763581886214, 10);
    expect(r.gav).toBeCloseTo(0.6861914812628054, 10);
  });
  it('honours the alternative', () => {
    expect(pairedTTest(A, B, { alternative: 'greater' }).pValue).toBeCloseTo(0.0007933199316235816, 10);
    expect(pairedTTest(A, B, { alternative: 'less' }).pValue).toBeCloseTo(0.9992066800683764, 10);
  });
  it('handles zero-variance differences without NaN', () => {
    const z = pairedTTest([1, 2, 3], [1, 2, 3]);
    expect(z.t).toBe(0);
    expect(z.pTwoSided).toBe(1);
    const shift = pairedTTest([2, 3, 4], [1, 2, 3]);
    expect(shift.t).toBe(Infinity);
    expect(shift.pTwoSided).toBe(0);
  });
  it('rejects bad input', () => {
    expect(() => pairedTTest([1], [2])).toThrow(/at least 2/);
    expect(() => pairedTTest([1, 2], [1])).toThrow(/same length/);
    expect(() => pairedTTest([1, NaN], [1, 2])).toThrow(/finite/);
  });
});

describe('tostPaired / nonInferiorityPaired', () => {
  it('matches statsmodels ttost_paired (not equivalent at ±0.02)', () => {
    const r = tostPaired(A, B, -0.02, 0.02);
    expect(r.t1).toBeCloseTo(7.077002858954409, 9);
    expect(r.p1).toBeCloseTo(2.905639988393253e-5, 12);
    expect(r.t2).toBeCloseTo(1.8347785189881811, 9);
    expect(r.p2).toBeCloseTo(0.9501321199950173, 10);
    expect(r.pValue).toBeCloseTo(0.9501321199950173, 10);
    expect(r.equivalent).toBe(false);
  });
  it('matches statsmodels ttost_paired (equivalent at ±0.06)', () => {
    const r = tostPaired(A, B, -0.06, 0.06);
    expect(r.t1).toBeCloseTo(12.319227198920636, 9);
    expect(r.t2).toBeCloseTo(-3.407445820978047, 9);
    expect(r.pValue).toBeCloseTo(0.0038905101280150953, 10);
    expect(r.equivalent).toBe(true);
    // 1 − 2α confidence interval lies inside the margin.
    expect(r.ciLow).toBeGreaterThan(-0.06);
    expect(r.ciHigh).toBeLessThan(0.06);
  });
  it('rejects an empty margin', () => {
    expect(() => tostPaired(A, B, 0.02, -0.02)).toThrow(/low < high/);
  });
  it('non-inferiority equals the lower TOST arm (higher is better)', () => {
    const ni = nonInferiorityPaired(A, B, 0.02);
    expect(ni.t).toBeCloseTo(7.077002858954409, 9);
    expect(ni.pValue).toBeCloseTo(2.905639988393253e-5, 12);
    expect(ni.nonInferior).toBe(true);
  });
  it('non-inferiority for lower-is-better metrics flips the direction', () => {
    // B − A for HD95-like metrics: A non-inferior if mean(A − B) < +margin.
    const ni = nonInferiorityPaired(B, A, 0.02, { higherIsBetter: false });
    // A_new = B values, B_ref = A values: mean diff = −0.034, upper arm: t = (−0.034 − 0.02)/se
    expect(ni.nonInferior).toBe(true);
    expect(ni.t).toBeCloseTo(-7.077002858954409, 9);
  });
});

describe('multiplicity adjustment', () => {
  const p = [0.01, 0.04, 0.03, 0.005, 0.2];
  it('Holm matches statsmodels multipletests(method="holm")', () => {
    const h = holmAdjust(p);
    [0.04, 0.09, 0.09, 0.025, 0.2].forEach((v, i) => expect(h[i]).toBeCloseTo(v, 12));
    holmAdjust([0.5, 0.5, 0.001]).forEach((v, i) => expect(v).toBeCloseTo([1, 1, 0.003][i]!, 12));
  });
  it('Benjamini–Hochberg matches statsmodels multipletests(method="fdr_bh")', () => {
    const h = bhAdjust(p);
    [0.025, 0.05, 0.05, 0.025, 0.2].forEach((v, i) => expect(h[i]).toBeCloseTo(v, 12));
    bhAdjust([0.5, 0.5, 0.001]).forEach((v, i) => expect(v).toBeCloseTo([0.5, 0.5, 0.003][i]!, 12));
  });
  it('handles empty input', () => {
    expect(holmAdjust([])).toEqual([]);
    expect(bhAdjust([])).toEqual([]);
  });
});

describe('alignByCase', () => {
  it('pairs by case id and reports unpaired and non-finite cases', () => {
    const a = new Map([
      ['c1', 1],
      ['c2', 2],
      ['c3', NaN],
      ['c4', 4],
    ]);
    const b = new Map([
      ['c2', 1],
      ['c1', 0.5],
      ['c3', 3],
      ['c5', 5],
    ]);
    const r = alignByCase(a, b);
    expect(r.caseIds).toEqual(['c1', 'c2']);
    expect(r.a).toEqual([1, 2]);
    expect(r.b).toEqual([0.5, 1]);
    expect(r.onlyA).toEqual(['c4']);
    expect(r.onlyB).toEqual(['c5']);
    expect(r.nonFinite).toEqual(['c3']);
  });
});

describe('pairedLeaderboard', () => {
  const mk = (vals: number[], extra?: [string, number]) => {
    const m = new Map(vals.map((v, i) => [`c${i}`, v] as [string, number]));
    if (extra) m.set(extra[0], extra[1]);
    return m;
  };
  const C = A.map((v) => v - 0.1 + (v % 0.03)); // clearly worse than A and B
  const models = [
    { id: 'B', values: mk(B) },
    { id: 'A', values: mk(A, ['only-in-A', 0.99]) },
    { id: 'C', values: mk(C) },
  ];

  it('runs all pairs with Holm adjustment and reports dropped cases', () => {
    const lb = pairedLeaderboard(models, { adjust: 'holm' });
    expect(lb.comparisons).toHaveLength(3);
    const ab = lb.comparisons.find((c) => c.a === 'A' && c.b === 'B')!;
    expect(ab.alignment.n).toBe(10);
    expect(ab.alignment.onlyA).toEqual(['only-in-A']);
    expect(ab.test!.t).toBeCloseTo(4.455890688971295, 9);
    const raw = lb.comparisons.map((c) => c.test!.pTwoSided);
    const adj = holmAdjust(raw);
    lb.comparisons.forEach((c, i) => expect(c.pAdjusted).toBeCloseTo(adj[i]!, 14));
    expect(lb.commonCases).toBe(10);
  });

  it('orders comparisons so the better model is A (positive difference)', () => {
    const lb = pairedLeaderboard(models, {});
    for (const c of lb.comparisons) expect(c.test!.meanDiff).toBeGreaterThanOrEqual(0);
  });

  it('ranks with ties when the adjusted difference is not significant', () => {
    // A and B differ significantly here, so make a near-copy of A that is tied with it.
    const A2 = A.map((v, i) => v + (i % 2 === 0 ? 0.001 : -0.001));
    const lb = pairedLeaderboard(
      [
        { id: 'A', values: mk(A) },
        { id: 'A2', values: mk(A2) },
        { id: 'C', values: mk(C) },
      ],
      { adjust: 'holm' },
    );
    const rank = Object.fromEntries(lb.rows.map((r) => [r.id, r.rank]));
    expect(rank.A).toBe(1);
    expect(rank.A2).toBe(1);
    expect(rank.C).toBe(3);
  });

  it('lower-is-better metrics rank the smallest mean first', () => {
    const lb = pairedLeaderboard(
      [
        { id: 'big', values: mk(A.map((v) => v * 10)) },
        { id: 'small', values: mk(B.map((v) => v)) },
      ],
      { higherIsBetter: false },
    );
    expect(lb.rows[0]!.id).toBe('small');
    expect(lb.rows[0]!.rank).toBe(1);
    expect(lb.rows[1]!.rank).toBe(2);
  });

  it('vs-baseline mode compares every model to the baseline only, with BH', () => {
    const lb = pairedLeaderboard(models, { mode: 'vs-baseline', baseline: 'B', adjust: 'bh' });
    expect(lb.comparisons).toHaveLength(2);
    for (const c of lb.comparisons) expect([c.a, c.b]).toContain('B');
    const raw = lb.comparisons.map((c) => c.test!.pTwoSided);
    const adj = bhAdjust(raw);
    lb.comparisons.forEach((c, i) => expect(c.pAdjusted).toBeCloseTo(adj[i]!, 14));
  });

  it('adds TOST when an equivalence margin is given', () => {
    const lb = pairedLeaderboard(models, { equivalenceMargin: 0.06 });
    const ab = lb.comparisons.find((c) => c.a === 'A' && c.b === 'B')!;
    expect(ab.tost!.pValue).toBeCloseTo(0.0038905101280150953, 10);
  });

  it('records an error instead of throwing when a pair has < 2 shared cases', () => {
    const lb = pairedLeaderboard([
      { id: 'X', values: new Map([['a', 1]]) },
      { id: 'Y', values: new Map([['a', 2], ['b', 3]]) },
    ]);
    expect(lb.comparisons[0]!.test).toBeNull();
    expect(lb.comparisons[0]!.error).toBe('Only 1 case is shared; at least 2 paired cases are needed.');
    expect(lb.testedPairs).toBe(0);
  });

  it('says plainly when no case is shared, and counts no tested pair', () => {
    const lb = pairedLeaderboard([
      { id: 'X', values: new Map([['ds-a', 0.8]]) },
      { id: 'Y', values: new Map([['ds-b', 0.7]]) },
    ]);
    expect(lb.comparisons[0]!.error).toBe('No cases are shared; at least 2 paired cases are needed.');
    expect(lb.testedPairs).toBe(0);
    expect(lb.commonCases).toBe(0);
  });

  it('counts the pairs a test ran on', () => {
    expect(pairedLeaderboard(models).testedPairs).toBe(pairedLeaderboard(models).comparisons.length);
  });

  it('rejects an unknown baseline', () => {
    expect(() => pairedLeaderboard(models, { mode: 'vs-baseline', baseline: 'nope' })).toThrow(/baseline/);
  });

  it('rejects an α outside (0, 0.5)', () => {
    expect(() => pairedLeaderboard(models, { alpha: 0 })).toThrow('α must be between 0 and 0.5');
    expect(() => pairedLeaderboard(models, { alpha: 0.7 })).toThrow('α must be between 0 and 0.5');
  });

  it('puts models without finite values last, in a stable order', () => {
    const lb = pairedLeaderboard([
      { id: 'n1', values: mk([NaN, NaN]) },
      { id: 'A', values: mk(A) },
      { id: 'n2', values: mk([NaN, NaN]) },
    ]);
    expect(lb.rows.map((r) => r.id)).toEqual(['A', 'n1', 'n2']);
  });

  it('in vs-baseline mode with a margin, tests non-inferiority of each model against the baseline', () => {
    const lb = pairedLeaderboard(models, { mode: 'vs-baseline', baseline: 'B', equivalenceMargin: 0.02 });
    const ab = lb.comparisons.find((c) => c.a === 'A')!;
    expect(ab.nonInferiority!.pValue).toBeCloseTo(2.905639988393253e-5, 12);
    expect(ab.nonInferiority!.nonInferior).toBe(true);
    // all-pairs mode does not have a reference model, so no non-inferiority there
    expect(pairedLeaderboard(models, { equivalenceMargin: 0.02 }).comparisons[0]!.nonInferiority).toBeUndefined();
  });

  it('adds a patient-level bootstrap CI when cases are grouped by patient', () => {
    const patient = (caseId: string) => `p${Math.floor(Number(caseId.slice(1)) / 2)}`;
    const lb = pairedLeaderboard(models, { clusterOf: patient });
    const ab = lb.comparisons.find((c) => c.a === 'A' && c.b === 'B')!;
    expect(ab.clusterBootstrap!.clusters).toBe(5);
    expect(ab.clusterBootstrap!.n).toBe(10);
    expect(ab.clusterBootstrap!.meanDiff).toBeCloseTo(0.034, 12);
    // without patient ids nothing is added
    expect(pairedLeaderboard(models).comparisons[0]!.clusterBootstrap).toBeUndefined();
  });
});

describe('multiplicity input checks', () => {
  it('rejects NaN p-values', () => {
    expect(() => holmAdjust([0.1, NaN])).toThrow(/p-values/);
    expect(() => bhAdjust([NaN])).toThrow(/p-values/);
  });
});

describe('pairedLeaderboard with several cases per patient', () => {
  // 12 cases from 4 patients (3 each).
  const ids = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const patientOf = (id: string) => `p${Math.floor(Number(id.slice(1)) / 3)}`;
  const a = [0.9, 0.91, 0.89, 0.8, 0.82, 0.81, 0.85, 0.86, 0.84, 0.95, 0.94, 0.96];
  const b = [0.86, 0.88, 0.87, 0.81, 0.8, 0.8, 0.83, 0.82, 0.83, 0.9, 0.91, 0.9];
  const m = (v: number[]) => new Map(ids.map((id, i) => [id, v[i]!]));

  it('tests the patients’ mean differences, keeps the case-level test as detail', () => {
    const lb = pairedLeaderboard([{ id: 'A', values: m(a) }, { id: 'B', values: m(b) }], { clusterOf: patientOf });
    const c = lb.comparisons[0]!;
    expect(c.unit).toBe('patient');
    expect(c.units).toBe(4);
    const mean3 = (v: number[], p: number) => (v[3 * p]! + v[3 * p + 1]! + v[3 * p + 2]!) / 3;
    const pa = [0, 1, 2, 3].map((p) => mean3(a, p));
    const pb = [0, 1, 2, 3].map((p) => mean3(b, p));
    const ref = pairedTTest(pa, pb);
    expect(c.inference!.df).toBe(3);
    expect(c.inference!.pTwoSided).toBeCloseTo(ref.pTwoSided, 12);
    expect(c.pAdjusted).toBeCloseTo(ref.pTwoSided, 12);
    // The case-level test treats 12 correlated cases as independent: smaller p.
    expect(c.test!.df).toBe(11);
    expect(c.test!.pTwoSided).toBeLessThan(c.inference!.pTwoSided);
    expect(c.clusterBootstrap!.clusters).toBe(4);
  });

  it('one case per patient is the case-level test', () => {
    const lb = pairedLeaderboard([{ id: 'A', values: m(a) }, { id: 'B', values: m(b) }], { clusterOf: (id) => `p-${id}` });
    expect(lb.comparisons[0]!.unit).toBe('case');
    expect(lb.comparisons[0]!.inference).toBe(lb.comparisons[0]!.test);
  });

  it('all cases from one patient: no test, with the reason', () => {
    const lb = pairedLeaderboard([{ id: 'A', values: m(a) }, { id: 'B', values: m(b) }], { clusterOf: () => 'p1' });
    const c = lb.comparisons[0]!;
    expect(c.inference).toBeNull();
    expect(c.test).not.toBeNull();
    expect(c.significant).toBe(false);
    expect(c.error).toBe('All 12 shared cases come from 1 patient; at least 2 patients are needed.');
    expect(lb.testedPairs).toBe(0);
  });

  it('TOST runs on patient means too', () => {
    const lb = pairedLeaderboard([{ id: 'A', values: m(a) }, { id: 'B', values: m(b) }], { clusterOf: patientOf, equivalenceMargin: 0.1 });
    expect(lb.comparisons[0]!.tost!.df).toBe(3);
  });
});

describe('pairedLeaderboard bookkeeping', () => {
  it('says which side a non-finite value came from', () => {
    const r = alignByCase(
      new Map([
        ['c1', Infinity],
        ['c2', NaN],
        ['c3', 1],
      ]),
      new Map([
        ['c1', 1],
        ['c2', NaN],
        ['c3', 2],
      ]),
    );
    expect(r.nonFiniteA).toEqual(['c1', 'c2']);
    expect(r.nonFiniteB).toEqual(['c2']);
  });

  it('a pairwise result against the ordering ties the two instead of ranking the worse model first', () => {
    // A ranks first on the 10 cases all three share, but B beats A clearly on the 50 cases A and B share.
    const ids = Array.from({ length: 50 }, (_, i) => `c${i}`);
    const wob = (i: number) => ((i * 37) % 11) / 2000;
    const A = new Map(ids.map((id, i) => [id, i < 10 ? 0.83 + wob(i) : 0.8 + wob(i)]));
    const B = new Map(ids.map((id, i) => [id, i < 10 ? 0.8 + wob(i + 1) : 0.83 + wob(i + 2)]));
    const C = new Map(ids.slice(0, 10).map((id, i) => [id, 0.75 + wob(i)]));
    const lb = pairedLeaderboard([{ id: 'A', values: A }, { id: 'B', values: B }, { id: 'C', values: C }], {});
    expect(lb.rows[0]!.id).toBe('A');
    const ab = lb.comparisons.find((c) => (c.a === 'A' && c.b === 'B') || (c.a === 'B' && c.b === 'A'))!;
    expect(ab.significant).toBe(true);
    expect(betterOf(ab, true)).toBe('B');
    expect(lb.rows.find((r) => r.id === 'B')!.rank).toBe(1);
  });
});
