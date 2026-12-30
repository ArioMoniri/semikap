/**
 * Scored endpoints on an ordinal scale in the results engine (#288 E3): the
 * confusion table over the plan's levels, agreement at each declared cut-off
 * (primary at the primary cut-off, as in E2: HER2 0 against 1+ or higher,
 * Grade Group 1 against 2 or higher), and weighted kappa with the plan's
 * weights beside unweighted kappa, each with a patient-cluster bootstrap
 * interval (primary) and the asymptotic interval (secondary).
 *
 * External references: tests/fixtures/ordinal-agreement/refs.json, written by
 * `Rscript scripts/stats_refs_e3.R` (R 4.3.3) from the made-up tables of grades
 * beside it (her2.csv, gleason.csv; pure data, no images):
 * - kappa, unweighted and with linear ("equal") and quadratic ("squared")
 *   weights: irr 0.85 `kappa2`, checked in the script against psych 2.6.9
 *   `cohen.kappa` (its R/kappa.R sourced: psych needs mnormt and nlme, which
 *   would not build here);
 * - the asymptotic standard errors: psych `cohen.kappa`'s `var.kappa` and
 *   `var.weighted` (Fleiss, Cohen & Everitt 1969);
 * - Wilson intervals at each cut-off: base R `prop.test(correct = FALSE)`.
 * The bootstrap intervals are checked against E9's exhaustive reference in
 * tests/exhaustive-bootstrap.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { preLockChecklist } from '../src/lib/plan/gate';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { scoringWords, type OrdinalScale, type ScoringPlan } from '../src/lib/plan/scoring';
import { createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeStudyResults, resultsDigest, type ProportionMeasure, type StudyResults } from '../src/lib/results/engine';
import { cohenKappa, weightedKappa } from '../src/lib/stats/kappa';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'ordinal-agreement');
type Wil = { x: number; n: number; estimate: number | null; low: number | null; high: number | null };
type K = { kappa: number; se: number; low: number; high: number };
type RuleRef = { upperUpper: number; upperLower: number; lowerUpper: number; lowerLower: number; sensitivity: Wil; specificity: Wil; overallAgreement: Wil };
interface SetRef {
  pairs: number;
  /** Rows: product, columns: reference (R's `table(product, reference)`). */
  table: number[][];
  unweighted: K;
  linear: K;
  quadratic: K;
  cutoffs: { cutoff: string; analyses: Record<'intention-to-diagnose' | 'exclude', RuleRef> }[];
}
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as { alpha: number } & Record<'her2' | 'gleason', SetRef>;

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
const DATA = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

const BASE: Omit<ScoringPlan, 'scale' | 'primaryCutoff' | 'marker' | 'antibody' | 'guideline' | 'tissue'> = {
  platform: 'Automated stainer, laboratory protocol 4',
  method: 'global',
  region: { source: 'whole-slide', label: null, annotationSha256: null },
};
const SCORING: Record<'her2' | 'gleason', ScoringPlan> = {
  her2: {
    ...BASE,
    marker: 'her2',
    antibody: { clone: '4B5' },
    tissue: 'Breast, invasive carcinoma, core biopsy',
    guideline: { id: 'asco-cap-her2', year: 2018 },
    scale: { kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' },
    primaryCutoff: 0,
  },
  gleason: {
    ...BASE,
    marker: 'gleason',
    antibody: null,
    tissue: 'Prostate, needle biopsy',
    guideline: { id: 'isup-gleason', year: 2014 },
    scale: { kind: 'ordinal', levels: ['1', '2', '3', '4', '5'], cutoffs: ['2', '4'], weights: 'linear' },
    primaryCutoff: 0,
  },
};

/** A made-up table of grades as slide units: each grade is its rank on the plan's scale, as the slide import reads it. */
function units(name: 'her2' | 'gleason'): EvalUnit[] {
  const levels = (SCORING[name].scale as OrdinalScale).levels;
  const [, ...lines] = readFileSync(join(FIX, `${name}.csv`), 'utf8').trim().split('\n');
  return lines.map((l) => {
    const [slide, patient, ref, prod] = l.split(',');
    const rank = (t: string | undefined) => (t === undefined || t === '' ? null : levels.indexOf(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide', strata: {}, reference: { positive: null, score: rank(ref) }, scores: { A: rank(prod) } };
  });
}

function plan(scoring: ScoringPlan, over: Partial<AnalysisPlan> = {}): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Immunostain grades, local check',
      domain: 'pathology',
      intendedUse: 'Grade an immunostain on biopsies.',
      population: { description: 'Made-up biopsies', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring,
    ...over,
  };
}
const withScale = (s: ScoringPlan, patch: Partial<OrdinalScale>): ScoringPlan => ({ ...s, scale: { ...(s.scale as OrdinalScale), ...patch } });

async function results(p: AnalysisPlan, us: readonly EvalUnit[]): Promise<StudyResults> {
  expect(validatePlan(p)).toEqual([]);
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e3' }), DATA, ctx);
  return computeStudyResults(s, us, ctx);
}

/** The app's normal quantile agrees with R's qnorm to about 1e-9, so what depends on it is pinned to 8 digits. */
const Q = 8;
const transpose = (t: number[][]) => t[0]!.map((_, j) => t.map((r) => r[j]!));

function expectWilson(m: ProportionMeasure, ref: Wil) {
  expect([m.numerator, m.denominator]).toEqual([ref.x, ref.n]);
  if (ref.estimate === null) return expect(m.estimate).toBeNull();
  expect(m.estimate).toBeCloseTo(ref.estimate, 15);
  expect(m.wilson.low).toBeCloseTo(ref.low!, Q);
  expect(m.wilson.high).toBeCloseTo(ref.high!, Q);
}

const SETS = ['her2', 'gleason'] as const;

describe('kappa (stats/kappa.ts, moved from Monitor) against R', () => {
  for (const name of SETS) {
    it(`${name}: unweighted, linear and quadratic kappa (irr) and their asymptotic SE (psych)`, () => {
      const ref = REFS[name];
      const t = ref.table;
      const cases: [ReturnType<typeof cohenKappa>, K][] = [
        [cohenKappa(t), ref.unweighted],
        [weightedKappa(t, 'linear'), ref.linear],
        [weightedKappa(t, 'quadratic'), ref.quadratic],
      ];
      for (const [got, want] of cases) {
        expect(got.kappa).toBeCloseTo(want.kappa, 13);
        expect(got.se).toBeCloseTo(want.se, 12);
        expect(got.low).toBeCloseTo(want.low, Q);
        expect(got.high).toBeCloseTo(want.high, Q);
      }
      // Kappa does not depend on which rater is the rows.
      expect(weightedKappa(transpose(t), 'quadratic').kappa).toBeCloseTo(ref.quadratic.kappa, 13);
      expect(weightedKappa(transpose(t), 'quadratic').se).toBeCloseTo(ref.quadratic.se, 12);
    });
  }
});

describe('ordinal scored results in the engine: HER2 and Grade Groups', () => {
  for (const name of SETS) {
    const ref = REFS[name];
    const sc = SCORING[name].scale as OrdinalScale;
    it(`${name}: per-boundary agreement at each declared cut-off, the primary first, with R's Wilson intervals`, async () => {
      const r = await results(plan(SCORING[name]), units(name));
      expect(r.scored!.kind).toBe('ordinal');
      expect(r.products).toEqual([]);
      const p = r.scored!.products[0]!;
      expect(p.cutoffs.map((c) => [c.index, c.primary, c.text])).toEqual([
        [0, true, sc.cutoffs[0]],
        [1, false, sc.cutoffs[1]],
      ]);
      for (const c of p.cutoffs) {
        const cr = ref.cutoffs[c.index]!;
        expect(cr.cutoff).toBe(c.text);
        for (const a of c.analyses) {
          const rr = cr.analyses[a.failureRule];
          expect(a.table).toMatchObject({ upperUpper: rr.upperUpper, upperLower: rr.upperLower, lowerUpper: rr.lowerUpper, lowerLower: rr.lowerLower });
          expectWilson(a.sensitivity, rr.sensitivity);
          expectWilson(a.specificity, rr.specificity);
          expectWilson(a.overallAgreement, rr.overallAgreement);
          for (const m of [a.sensitivity, a.specificity, a.overallAgreement]) expect(m.primaryInterval).toBe('cluster-bootstrap');
        }
      }
    });

    it(`${name}: the confusion table over every level and kappa with the plan's weights, bootstrap first, asymptotic second`, async () => {
      const r = await results(plan(SCORING[name]), units(name));
      const p = r.scored!.products[0]!;
      expect('continuous' in p).toBe(false);
      const o = p.ordinal!;
      expect(o.role).toBe('secondary');
      expect(o.levels).toEqual(sc.levels);
      expect(o.n).toBe(ref.pairs);
      expect(o.leftOut).toBe(r.units.withReference - ref.pairs);
      // Rows: the reference's grade, columns: the product's.
      expect(o.table).toEqual(transpose(ref.table));
      expect(o.weighted.weights).toBe(sc.weights);
      expect(o.unweighted.weights).toBe('none');
      for (const [k, want] of [
        [o.weighted, ref[sc.weights]],
        [o.unweighted, ref.unweighted],
      ] as const) {
        expect(k.estimate).toBeCloseTo(want.kappa, 13);
        expect(k.se).toBeCloseTo(want.se, 12);
        expect(k.interval).toMatchObject({ method: 'asymptotic-kappa' });
        expect(k.interval!.low).toBeCloseTo(want.low, Q);
        expect(k.interval!.high).toBeCloseTo(want.high, Q);
        expect(k.primaryInterval).toBe('cluster-bootstrap');
        expect(k.bootstrap).toMatchObject({ method: 'cluster-bootstrap', resampled: 'patient', estimable: true, units: ref.pairs, B: 2000, seed: 20261227 });
      }
      // Exact agreement: the same grade, of the slides with both grades.
      const diag = ref.table.reduce((s, row, i) => s + row[i]!, 0);
      expect([o.exactAgreement.numerator, o.exactAgreement.denominator]).toEqual([diag, ref.pairs]);
      expect(o.exactAgreement.primaryInterval).toBe('cluster-bootstrap');
    });
  }

  it('the other weights, when the plan declares them', async () => {
    const r = await results(plan(withScale(SCORING.her2, { weights: 'linear' })), units('her2'));
    expect(r.scored!.products[0]!.ordinal!.weighted.estimate).toBeCloseTo(REFS.her2.linear.kappa, 13);
  });

  it('the plan’s endpoints are read at the primary cut-off: HER2 0 against 1+ or higher', async () => {
    const r = await results(plan(SCORING.her2), units('her2'));
    const at = r.scored!.products[0]!.cutoffs[0]!;
    expect([at.upper, at.lower]).toEqual(['1+ or higher', '0']);
    expect(r.endpoints[0]!.analyses.map((a) => a.measure)).toEqual(at.analyses.map((a) => a.sensitivity));
    // 21 slides with a reference grade (H18 has none), 15 of them 1+ or higher.
    expect(r.units).toMatchObject({ total: 22, noReference: 1, withReference: 21, positive: 15, negative: 6 });
    const gg = (await results(plan(SCORING.gleason), units('gleason'))).scored!.products[0]!.cutoffs[0]!;
    expect([gg.upper, gg.lower]).toEqual(['2 or higher', '1']);
  });

  it('shuffled slides give identical results; a grade off the scale is refused', async () => {
    const a = await results(plan(SCORING.gleason), units('gleason'));
    const b = await results(plan(SCORING.gleason), [...units('gleason')].reverse());
    expect(b).toStrictEqual(a);
    expect(await resultsDigest(b)).toBe(await resultsDigest(a));
    const off = units('gleason').map((u) => (u.unitId === 'G01' ? { ...u, scores: { A: 5 } } : u));
    await expect(results(plan(SCORING.gleason), off)).rejects.toThrow('A product score is not a level of the plan’s scale.');
    const half = units('gleason').map((u) => (u.unitId === 'G01' ? { ...u, scores: { A: 1.5 } } : u));
    await expect(results(plan(SCORING.gleason), half)).rejects.toThrow('A product score is not a level of the plan’s scale.');
  });

  it('too few slides: kappa is not estimable, with the reason, never 0', async () => {
    const r = await results(plan(SCORING.her2), units('her2').filter((u) => u.unitId === 'H01'));
    const o = r.scored!.products[0]!.ordinal!;
    expect(o.weighted.estimate).toBeNull();
    expect(o.weighted.reason).toBe('Not estimable: kappa needs grades that vary; these slides give one cell of the table only.');
  });
});

describe('the plan: an ordinal scale is lockable, with its declared weights', () => {
  it('weights are required and shown in words; the lock checklist has nothing left', () => {
    const p = plan(SCORING.her2);
    expect(validatePlan(p)).toEqual([]);
    expect(preLockChecklist({ plan: p, dataBlocking: [], hasData: true })).toEqual([]);
    const none = { ...SCORING.her2, scale: { ...(SCORING.her2.scale as OrdinalScale), weights: undefined } } as unknown as ScoringPlan;
    expect(validatePlan(plan(none))).toContain('scoring.scale.weights is missing (use null when it does not apply)');
    expect(validatePlan(plan(withScale(SCORING.her2, { weights: 'cubic' as never })))).toContain('scoring.scale.weights must be one of linear, quadratic');
    const w = Object.fromEntries(scoringWords(SCORING.her2).map((x) => [x.label, x.text]));
    expect(w['Weighted kappa']).toBe('Quadratic weights: a disagreement of d levels out of k counts (d / (k − 1))²; unweighted kappa beside it');
    expect(Object.fromEntries(scoringWords(SCORING.gleason).map((x) => [x.label, x.text]))['Weighted kappa']).toBe(
      'Linear weights: a disagreement of d levels out of k counts d / (k − 1); unweighted kappa beside it',
    );
  });
});
