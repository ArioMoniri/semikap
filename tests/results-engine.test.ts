/**
 * The results engine of a locked-plan study (#258 slice S2; medical review P2
 * and P5; strict review T5, T6 and T7; decision 1 acceptance 1).
 *
 * External references: tests/fixtures/results-engine/refs.json, written by
 * `python3 scripts/stats_refs_s2.py` (NumPy, SciPy 1.18.1, statsmodels 0.15.0)
 * from tests/fixtures/results-engine/units.json, a made-up numeric table of
 * 60 exams of 30 patients (pure math, no images). Per statistic:
 * - Wilson: statsmodels `proportion_confint(x, n, alpha=0.05, method='wilson')`.
 * - Exact McNemar: statsmodels `mcnemar([[0, b], [c, 0]], exact=True).pvalue`;
 *   mid-p: SciPy `2·binom.cdf(k, n, .5) − binom.pmf(k, n, .5)`.
 * - Paired difference: Newcombe 1998b method 10 (the port in stats_refs_s1.py,
 *   checked against Newcombe 1998b Table III).
 * - AUC: SciPy `mannwhitneyu(pos, neg).statistic / (m·n)`.
 * - Paired DeLong: an independent NumPy DeLong from the full m × n Heaviside
 *   kernel, with `scipy.stats.norm` (as in tests/delong-ci.test.ts).
 * - Patient-cluster bootstrap (ratios, AUC and ΔAUC): an independent Python
 *   port of the scheme (mulberry32, patients in sorted order, nearest-rank
 *   percentile), which must agree to the last digit.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDataFingerprint,
  type DataFingerprint,
  type FileFingerprint,
} from '../src/lib/plan/fingerprint';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import {
  BuildChangedError,
  createStudy,
  lockedAnalysis,
  lockStudy,
  NotLockedError,
  type Study,
  type StudyContext,
} from '../src/lib/plan/study';
import {
  computeResults,
  computeStudyResults,
  ResultsInputError,
  resultsDigest,
  type ProportionMeasure,
  type StudyResults,
} from '../src/lib/results/engine';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'results-engine');
const UNITS = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
type Boot = {
  low: number;
  high: number;
  valid: number;
  degenerate: number;
  clusters?: number;
  pValue?: number | null;
  pBelow?: boolean;
};
type Prop = { x: number; n: number; low: number; high: number; boot: Boot };
type ProductRef = {
  units: number;
  clusters: number;
  tp: number;
  fn: number;
  fp: number;
  tn: number;
  sensitivity: Prop;
  specificity: Prop;
  falseAlarmRate: Prop;
  falseAlarmsPer100: Prop;
  auc: { estimate: number; boot: Boot };
};
type Side = {
  table: [number, number, number, number];
  b: number;
  c: number;
  p: number;
  midP: number;
  difference: { estimate: number; low: number; high: number };
};
type PairRef = {
  units: number;
  mcnemar: { positives: Side; negatives: Side };
  delong: {
    auc1: number;
    auc2: number;
    diff: number;
    se: number;
    z: number;
    p: number;
    low: number;
    high: number;
  };
  deltaAucBoot: Boot;
};
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as {
  alpha: number;
  resamples: number;
  seed: number;
  analyses: Record<
    'intention-to-diagnose' | 'exclude',
    Record<'Product A' | 'Product B', ProductRef>
  >;
  pairs: Record<'intention-to-diagnose' | 'exclude', PairRef>;
  mcnemarTables: { b: number; c: number; p: number; midP: number }[];
};

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = {
  actor: 'Dr A',
  now: '2026-12-01T10:00:00.000Z',
  appVersion: '0.22.0',
  statsVersion: STATS_MODULE_VERSION,
};
const file = (
  role: FileFingerprint['role'],
  c: string,
  productId: string | null = null
): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: h(c),
  contentSha256: h(c),
});
const DATA: DataFingerprint = buildDataFingerprint([
  file('cases', 'a'),
  file('reference', 'b'),
  file('output', 'c', 'A'),
  file('output', 'd', 'B'),
]);

function plan(
  over: Partial<AnalysisPlan> = {},
  domain: 'radiology' | 'pathology' = 'radiology'
): AnalysisPlan {
  const p = draftPlan({
    title: 'Chest X-ray triage, 2026 cohort',
    domain,
    intendedUse: 'Flag adult chest radiographs with a suspected nodule for priority reading.',
    population: {
      description: 'Adults, consecutive outpatient exams',
      sites: ['site-1', 'site-2'],
    },
    products: [
      { id: 'A', name: 'Product A', version: '3.1' },
      { id: 'B', name: 'Product B', version: '1.0' },
    ],
    productUnderTest: 'A',
  });
  return {
    ...p,
    endpoints: {
      primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null },
      secondary: [
        { id: 'spec', metric: 'specificity', productId: 'A', target: null },
        { id: 'fa', metric: 'false-alarm-rate', productId: 'A', target: null },
        { id: 'fa100', metric: 'false-alarms-per-100', productId: 'A', target: null },
        { id: 'auc-a', metric: 'auc', productId: 'A', target: null },
        { id: 'auc-b', metric: 'auc', productId: 'B', target: null },
        { id: 'sens-b', metric: 'sensitivity', productId: 'B', target: null },
        { id: 'boxes', metric: 'finding-sensitivity', productId: 'A', target: null },
      ],
    },
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' },
    ],
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'patient' },
    alpha: REFS.alpha,
    ...over,
  };
}

async function lockedStudy(p: AnalysisPlan = plan()): Promise<Study> {
  return lockStudy(await createStudy(p, { ...ctx, id: 'study_1' }), DATA, ctx);
}
async function results(
  units: readonly EvalUnit[] = UNITS,
  p: AnalysisPlan = plan()
): Promise<StudyResults> {
  return computeStudyResults(await lockedStudy(p), units, ctx);
}

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Wilson from statsmodels agrees to about 1e-9: the app's normal quantile is accurate to that. */
function expectProportion(m: ProportionMeasure | null, r: Prop, scale = 1) {
  expect(m).not.toBeNull();
  expect(m!.numerator).toBe(r.x);
  expect(m!.denominator).toBe(r.n);
  expect(m!.estimate).toBe((r.x / r.n) * scale);
  // Relative agreement of about 1e-9 (the scale is 100 for false alarms per 100 units).
  expect(m!.wilson.low).toBeCloseTo(r.low, scale === 1 ? 8 : 6);
  expect(m!.wilson.high).toBeCloseTo(r.high, scale === 1 ? 8 : 6);
  // The bootstrap is a ratio of whole numbers: identical to the last digit.
  expect(m!.bootstrap.low).toBe(r.boot.low);
  expect(m!.bootstrap.high).toBe(r.boot.high);
  expect(m!.bootstrap.validDraws).toBe(r.boot.valid);
  expect(m!.bootstrap.degenerateDraws).toBe(r.boot.degenerate);
}

describe('the gate (decision 1 acceptance 1)', () => {
  it('a study without a locked version is refused with NotLockedError', async () => {
    const draft = await createStudy(plan(), { ...ctx, id: 'study_1' });
    expect(() => computeStudyResults(draft, UNITS, ctx)).toThrow(NotLockedError);
  });
  it('a plan that did not come through the gate is refused', async () => {
    const real = lockedAnalysis(await lockedStudy(), ctx);
    const forged = { ...real, plan: plan() };
    expect(() => computeResults(forged, UNITS)).toThrow(NotLockedError);
  });
  it('a different build is refused unless the caller accepts it, and the result says so', async () => {
    const s = await lockedStudy();
    const later = { ...ctx, appVersion: '0.23.0' };
    expect(() => computeStudyResults(s, UNITS, later)).toThrow(BuildChangedError);
    const r = computeStudyResults(s, UNITS, { ...later, acceptBuildChange: true });
    expect(r.build.buildMatches).toBe(false);
  });
  it('results carry the lock they came from and the stats version', async () => {
    const s = await lockedStudy();
    const r = computeStudyResults(s, UNITS, ctx);
    expect(r.schema).toBe('tamias.results.v1');
    expect(r.lockSha256).toBe(s.versions[0]!.lockSha256);
    expect(r.planSha256).toBe(s.versions[0]!.planSha256);
    expect(r.dataSha256).toBe(s.versions[0]!.dataSha256);
    expect(r.statsVersion).toBe(STATS_MODULE_VERSION);
    expect(r.version).toBe(1);
    expect(r.status.primary).toBe(true);
  });
  it('every parameter comes from the plan: the threshold, seed, B and alpha all move the numbers', async () => {
    const base = await results();
    const sensOf = (r: StudyResults) => r.products[0]!.analyses[0]!.sensitivity!;
    const t = await results(
      UNITS,
      plan({
        thresholds: [
          { productId: 'A', threshold: 0.8, positiveWhen: 'score>=threshold' },
          plan().thresholds[1]!,
        ],
      })
    );
    expect(sensOf(t).numerator).toBeLessThan(sensOf(base).numerator);
    const seed = await results(
      UNITS,
      plan({ bootstrap: { resamples: REFS.resamples, seed: 7, cluster: 'patient' } })
    );
    expect([
      sensOf(seed).bootstrap.low,
      sensOf(seed).bootstrap.high,
      seed.products[0]!.analyses[0]!.auc!.bootstrap.low,
    ]).not.toEqual([
      sensOf(base).bootstrap.low,
      sensOf(base).bootstrap.high,
      base.products[0]!.analyses[0]!.auc!.bootstrap.low,
    ]);
    const b = await results(
      UNITS,
      plan({ bootstrap: { resamples: 50, seed: REFS.seed, cluster: 'patient' } })
    );
    expect(sensOf(b).bootstrap.B).toBe(50);
    const a = await results(UNITS, plan({ alpha: 0.1 }));
    expect(sensOf(a).wilson.low!).toBeGreaterThan(sensOf(base).wilson.low!);
  });
  it('"score>threshold" and "score>=threshold" differ on a tie', async () => {
    const tie: EvalUnit[] = UNITS.map((u) =>
      u.unitId === 'e001'
        ? { ...u, reference: { positive: true }, scores: { ...u.scores, 'Product A': 0.5 } }
        : u
    );
    const ge = await results(tie);
    const gt = await results(
      tie,
      plan({
        thresholds: [
          { productId: 'A', threshold: 0.5, positiveWhen: 'score>threshold' },
          plan().thresholds[1]!,
        ],
      })
    );
    expect(ge.products[0]!.analyses[0]!.table!.tp - gt.products[0]!.analyses[0]!.table!.tp).toBe(1);
  });
});

describe('exam-level sensitivity, specificity and false alarms (medical review P2)', () => {
  for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
    for (const [i, name] of (['Product A', 'Product B'] as const).entries()) {
      it(`${name}, ${rule}: counts, Wilson (statsmodels) and the patient-cluster bootstrap (Python port)`, async () => {
        const r = await results();
        const ref = REFS.analyses[rule][name];
        const a = r.products[i]!.analyses.find((x) => x.failureRule === rule)!;
        expect(a.table).toMatchObject({
          tp: ref.tp,
          fn: ref.fn,
          fp: ref.fp,
          tn: ref.tn,
          units: ref.units,
          clusters: ref.clusters,
        });
        expectProportion(a.sensitivity, ref.sensitivity);
        expectProportion(a.specificity, ref.specificity);
        expectProportion(a.falseAlarmRate, ref.falseAlarmRate);
        expectProportion(a.falseAlarmsPer100, ref.falseAlarmsPer100, 100);
        expect(a.falseAlarmsPer100!.scale).toBe(100);
        expect(a.falseAlarmsPer100!.unit).toBe('exam');
        // AUC (SciPy Mann-Whitney U) and its patient-cluster bootstrap.
        expect(a.auc!.estimate).toBeCloseTo(ref.auc.estimate, 14);
        expect(a.auc!.bootstrap.low).toBe(ref.auc.boot.low);
        expect(a.auc!.bootstrap.high).toBe(ref.auc.boot.high);
      });
    }
  }
  it('intention-to-diagnose is primary and exclusion is the labelled sensitivity analysis', async () => {
    const r = await results();
    const [p, s] = r.products[0]!.analyses;
    expect(p!.failureRule).toBe('intention-to-diagnose');
    expect(p!.role).toBe('primary');
    expect(s!.failureRule).toBe('exclude');
    expect(s!.role).toBe('sensitivity-analysis');
    expect(s!.label).toMatch(/sensitivity analysis/i);
    // A has 2 failed positives and 1 failed negative; under intention-to-diagnose they count against it.
    expect(p!.table).toMatchObject({ failedPositive: 2, failedNegative: 1 });
    expect(p!.table!.fn - s!.table!.fn).toBe(2);
    expect(p!.table!.fp - s!.table!.fp).toBe(1);
    expect(r.products[0]!.failures).toEqual({ positive: 2, negative: 1 });
  });
  it('a plan with exclusion as primary and no sensitivity analysis gives one analysis', async () => {
    const r = await results(
      UNITS,
      plan({
        failureHandling: {
          primary: 'exclude',
          sensitivityAnalysis: 'none',
          missingReference: 'exclude',
        },
      })
    );
    expect(r.products[0]!.analyses.map((a) => [a.failureRule, a.role])).toEqual([
      ['exclude', 'primary'],
    ]);
  });
  it('units with no usable reference are left out and counted', async () => {
    const r = await results();
    expect(r.units).toMatchObject({ total: 60, noReference: 2, withReference: 58, clusters: 30 });
    expect(r.units.positive + r.units.negative).toBe(58);
  });
  it('several exams per patient: the cluster interval is primary and Wilson is labelled', async () => {
    const r = await results();
    expect(r.units.severalUnitsPerCluster).toBe(true);
    const m = r.products[0]!.analyses[0]!.sensitivity!;
    expect(m.primaryInterval).toBe('cluster-bootstrap');
    expect(m.wilson.note).toMatch(/independent/);
  });
  it('one exam per patient: Wilson is primary, and the patient bootstrap equals the exam bootstrap', async () => {
    // Patient ids that sort in the same order as the exam ids.
    const one = UNITS.map((u) => ({ ...u, clusterId: `q${u.unitId}` }));
    const byPatient = await results(one);
    const byExam = await results(
      one,
      plan({ bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'unit' } })
    );
    const a = byPatient.products[0]!.analyses[0]!.sensitivity!;
    const b = byExam.products[0]!.analyses[0]!.sensitivity!;
    expect(a.primaryInterval).toBe('wilson');
    expect([a.bootstrap.low, a.bootstrap.high]).toEqual([b.bootstrap.low, b.bootstrap.high]);
    expect(b.bootstrap.resampled).toBe('unit');
  });
  it('no reference-positive exams: sensitivity is not estimable, never 0', async () => {
    const neg = UNITS.map((u) => ({ ...u, reference: { positive: false } }));
    const m = (await results(neg)).products[0]!.analyses[0]!.sensitivity!;
    expect(m.denominator).toBe(0);
    expect(m.estimate).toBeNull();
    expect(m.wilson.low).toBeNull();
    expect(m.reason).toMatch(/no reference-positive exams/);
  });
  it('the endpoints list the plan order, each with its analyses, and a box endpoint is not computed here', async () => {
    const r = await results();
    expect(r.endpoints.map((e) => e.id)).toEqual([
      'primary',
      'spec',
      'fa',
      'fa100',
      'auc-a',
      'auc-b',
      'sens-b',
      'boxes',
    ]);
    expect(r.endpoints[0]!.primary).toBe(true);
    expect(r.endpoints[0]!.analyses[0]!.measure).toEqual(r.products[0]!.analyses[0]!.sensitivity);
    const boxes = r.endpoints.at(-1)!.analyses[0]!.measure;
    expect(boxes.kind).toBe('not-computed');
  });
  it('slide-level units (pathology) are counted and labelled per slide', async () => {
    const slides = UNITS.map((u) => ({ ...u, level: 'slide' as const }));
    const r = await results(slides, plan({}, 'pathology'));
    const exam = await results();
    expect(r.unitLevel).toBe('slide');
    const s = r.products[0]!.analyses[0]!;
    expect(s.sensitivity!.unit).toBe('slide');
    expect(s.falseAlarmsPer100!.label).toBe('False alarms per 100 slides');
    expect(s.sensitivity!.estimate).toBe(exam.products[0]!.analyses[0]!.sensitivity!.estimate);
    expect(s.sensitivity!.bootstrap.low).toBe(
      exam.products[0]!.analyses[0]!.sensitivity!.bootstrap.low
    );
  });
  it('units of the wrong level, duplicate unit ids and unknown products are refused', async () => {
    await expect(results(UNITS.map((u) => ({ ...u, level: 'slide' as const })))).rejects.toThrow(
      ResultsInputError
    );
    await expect(results(UNITS.map((u) => ({ ...u, level: 'slide' as const })))).rejects.toThrow(
      /exam/
    );
    await expect(results([...UNITS, UNITS[0]!])).rejects.toThrow(/twice/);
    await expect(results(UNITS.map((u) => ({ ...u, scores: { X: 0.1 } })))).rejects.toThrow(
      /Product A/
    );
    await expect(
      results(
        UNITS.map((u, i) =>
          i === 0 ? { ...u, scores: { ...u.scores, 'Product A': Number.NaN } } : u
        )
      )
    ).rejects.toThrow(/finite/);
  });
  it('a plan that combines slides needs the slide list to group them', async () => {
    const p = { ...plan({}, 'pathology'), aggregation: { to: 'patient' as const, rule: 'max' as const } };
    await expect(
      results(
        UNITS.map((u) => ({ ...u, level: 'slide' as const })),
        p
      )
    ).rejects.toThrow(/slide list is needed/);
  });
  it('scores keyed by plan product id (the pathology import) work the same as by product name', async () => {
    const byId = UNITS.map((u) => ({
      ...u,
      scores: { A: u.scores['Product A']!, B: u.scores['Product B']! },
    }));
    const a = await results(byId);
    const b = await results();
    expect(a.products).toEqual(b.products);
  });
});

describe('paired comparison (medical review P5, strict review T6 and T7)', () => {
  for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
    it(`${rule}: exact McNemar on positives and on negatives separately (statsmodels), paired Newcombe, DeLong (NumPy) and the cluster ΔAUC`, async () => {
      const r = await results();
      const ref = REFS.pairs[rule];
      const pa = r.vendorPairs[0]!.analyses.find((x) => x.failureRule === rule)!;
      expect(pa.units).toBe(ref.units);
      for (const side of ['positives', 'negatives'] as const) {
        const m = pa.mcnemar![side]!;
        const s = ref.mcnemar[side];
        expect([m.bothCorrect, m.onlyA, m.onlyB, m.neither]).toEqual(s.table);
        expect(m.pExact).toBeCloseTo(s.p, 12);
        expect(m.pMid).toBeCloseTo(s.midP, 12);
        expect(m.difference.estimate).toBeCloseTo(s.difference.estimate, 12);
        expect(m.difference.low).toBeCloseTo(s.difference.low, 8);
        expect(m.difference.high).toBeCloseTo(s.difference.high, 8);
      }
      expect(pa.mcnemar!.positives!.measure).toBe('sensitivity');
      expect(pa.mcnemar!.negatives!.measure).toBe('specificity');
      const d = pa.auc!;
      expect(d.aucA).toBeCloseTo(ref.delong.auc1, 14);
      expect(d.aucB).toBeCloseTo(ref.delong.auc2, 14);
      expect(d.delong!.se).toBeCloseTo(ref.delong.se, 12);
      expect(d.delong!.z).toBeCloseTo(ref.delong.z, 9);
      expect(d.delong!.pValue!).toBeCloseTo(ref.delong.p, 7);
      expect(d.delong!.low).toBeCloseTo(ref.delong.low, 7);
      expect(d.delong!.high).toBeCloseTo(ref.delong.high, 7);
      expect(d.bootstrap.low).toBe(ref.deltaAucBoot.low);
      expect(d.bootstrap.high).toBe(ref.deltaAucBoot.high);
      expect(d.bootstrap.pValue).toBe(ref.deltaAucBoot.pValue);
      expect(d.primaryInterval).toBe('cluster-bootstrap');
    });
  }

  /** Units for a pure McNemar table: n positives where A and B differ as asked. */
  function pairUnits(b: number, c: number, both = 5): EvalUnit[] {
    const out: EvalUnit[] = [];
    const add = (sa: number, sb: number, positive: boolean) =>
      out.push({
        unitId: `u${String(out.length).padStart(4, '0')}`,
        clusterId: `p${String(out.length).padStart(4, '0')}`,
        level: 'exam',
        strata: {},
        reference: { positive },
        scores: { 'Product A': sa, 'Product B': sb },
      });
    for (let i = 0; i < b; i++) add(0.9, 0.1, true);
    for (let i = 0; i < c; i++) add(0.1, 0.9, true);
    for (let i = 0; i < both; i++) add(0.9, 0.9, true);
    for (let i = 0; i < both; i++) add(0.1, 0.1, false);
    return out;
  }
  const mcPlan = () =>
    plan({
      vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact'] }],
      endpoints: {
        primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null },
        secondary: [],
      },
    });

  for (const t of REFS.mcnemarTables) {
    it(`b = ${t.b}, c = ${t.c}: exact p = ${t.p} (statsmodels mcnemar exact=True), never chi-squared`, async () => {
      const m = (await results(pairUnits(t.b, t.c), mcPlan())).vendorPairs[0]!.analyses[0]!.mcnemar!
        .positives!;
      expect([m.onlyA, m.onlyB]).toEqual([t.b, t.c]);
      expect(m.pExact).toBeCloseTo(t.p, 14);
      expect(m.pMid).toBeCloseTo(t.midP, 14);
    });
  }
  it('b = 30, c = 0 gives 2·0.5^30 = 1.8626e-9 (strict review T6)', async () => {
    const m = (await results(pairUnits(30, 0), mcPlan())).vendorPairs[0]!.analyses[0]!.mcnemar!
      .positives!;
    // 2·0.5^30 exactly is 1.862645149230957e-9; the #259 exact binomial (log-gamma) is within 1e-15 relative.
    expect(Math.abs(m.pExact / (2 * 0.5 ** 30) - 1)).toBeLessThan(1e-14);
    expect(m.pMid).toBe(0.5 ** 30); // whole-number arithmetic: exact
  });
  it('b + c = 0: p = 1 with the note "no discordant pairs"', async () => {
    const m = (await results(pairUnits(0, 0), mcPlan())).vendorPairs[0]!.analyses[0]!.mcnemar!
      .positives!;
    expect(m.pExact).toBe(1);
    expect(m.discordant).toBe(0);
    expect(m.note).toMatch(/no discordant pairs/i);
  });
  it('no McNemar on overall accuracy: only positives and negatives', async () => {
    const pa = (await results()).vendorPairs[0]!.analyses[0]!;
    expect(Object.keys(pa.mcnemar!).sort()).toEqual(['negatives', 'positives']);
  });
  it('fewer positives than the plan’s DeLong minimum: AUCs without a DeLong test, and the message names the minimum (T7)', async () => {
    // One positive: labels [1, 0, 0, 0] with AUC 1 vs 0.33 gave p = 0.046 before #259.
    const few: EvalUnit[] = [
      [true, 0.9, 0.2],
      [false, 0.1, 0.5],
      [false, 0.2, 0.1],
      [false, 0.3, 0.6],
    ].map(([pos, a, b], i) => ({
      unitId: `u${i}`,
      clusterId: `p${i}`,
      level: 'exam',
      strata: {},
      reference: { positive: pos as boolean },
      scores: { 'Product A': a as number, 'Product B': b as number },
    }));
    const d = (await results(few)).vendorPairs[0]!.analyses[0]!.auc!;
    expect(d.aucA).toBe(1);
    expect(d.delong).toBeNull();
    expect(d.delongReason).toContain('at least 10 reference-positive and 10 reference-negative exams');
  });
  it('the DeLong minimum comes from the plan (strict review T7: "a minimum named in the plan")', async () => {
    const r10 = await results();
    expect(r10.delongMinPerClass).toBe(10);
    expect(r10.vendorPairs[0]!.analyses[0]!.auc!.delong).not.toBeNull();
    // The fixture has fewer than 40 positives: a plan asking for 40 gets no DeLong test, named in its words.
    const r40 = await results(UNITS, plan({ delongMinPerClass: 40 }));
    expect(r40.delongMinPerClass).toBe(40);
    const d = r40.vendorPairs[0]!.analyses[0]!.auc!;
    expect(d.delong).toBeNull();
    expect(d.delongReason).toMatch(/^DeLong needs at least 40 reference-positive and 40 reference-negative exams; this has \d+ and \d+\./);
    expect(r40.products[0]!.analyses[0]!.auc!.delong).toBeNull();
    // Everything else is the same.
    expect(r40.products[0]!.analyses[0]!.sensitivity).toEqual(r10.products[0]!.analyses[0]!.sensitivity);
  });
  it('a DeLong variance of 0 with a non-zero difference gives no p-value, not p = 0 (T7)', async () => {
    // A separates the classes perfectly and B gives every exam the same score: every structural component
    // of A is 1 and of B is 0.5, so the variance of the difference is 0 while the difference is 0.5.
    const units: EvalUnit[] = [];
    for (let i = 0; i < 12; i++)
      units.push({
        unitId: `p${i}`,
        clusterId: `c${i}`,
        level: 'exam',
        strata: {},
        reference: { positive: true },
        scores: { 'Product A': 0.9, 'Product B': 0.5 },
      });
    for (let i = 0; i < 12; i++)
      units.push({
        unitId: `n${i}`,
        clusterId: `d${i}`,
        level: 'exam',
        strata: {},
        reference: { positive: false },
        scores: { 'Product A': 0.1, 'Product B': 0.5 },
      });
    const d = (await results(units)).vendorPairs[0]!.analyses[0]!.auc!;
    expect(d.aucA).toBe(1);
    expect(d.aucB).toBe(0.5);
    expect(d.delong!.pValue).toBeNull();
    expect(d.delongReason).toMatch(/undefined/);
    expect(d.delong!.low).toBeGreaterThanOrEqual(-1);
    expect(d.delong!.high).toBeLessThanOrEqual(1);
  });
});

describe('order independence and web/desktop parity (strict review T5)', () => {
  it('shuffled rows give identical results, to the last digit', async () => {
    const a = await results();
    for (const seed of [1, 2, 3]) {
      const rows = shuffled(UNITS, seed).map((u) => ({
        ...u,
        scores: Object.fromEntries(shuffled(Object.entries(u.scores), seed + 10)),
      }));
      expect(await results(rows)).toStrictEqual(a);
    }
  });
  it('patient ids in another Unicode form are the same patient', async () => {
    const nfd = UNITS.map((u) => ({
      ...u,
      clusterId: u.clusterId === 'p01' ? 'pé1'.normalize('NFD') : u.clusterId,
    }));
    const nfc = UNITS.map((u) => ({
      ...u,
      clusterId: u.clusterId === 'p01' ? 'pé1'.normalize('NFC') : u.clusterId,
    }));
    expect(await results(nfd)).toStrictEqual(await results(nfc));
  });
  it('the results are plain JSON with a pinned digest (the web and desktop builds run this same code)', async () => {
    const r = await results();
    expect(JSON.parse(JSON.stringify(r))).toStrictEqual(r);
    // Recorded under V8 (Node; the same engine as Chromium and the Windows desktop webview). There is no
    // platform branch (next test). Counts, Wilson and every bootstrap bound use only +, −, ×, ÷ and √, which
    // IEEE-754 rounds the same everywhere; the McNemar and DeLong p-values also use exp and log, which a
    // different JavaScript engine (JavaScriptCore on macOS and Linux) may round differently in the last bit.
    // Change this pin only together with a STATS_MODULE_VERSION bump.
    expect(await resultsDigest(r)).toBe(PINNED_DIGEST);
  });
  it('the engine and the stats it imports have no platform branch (no Tauri, window or navigator)', () => {
    const files = [
      'src/lib/results/engine.ts',
      'src/lib/stats/cluster-bootstrap.ts',
      'src/lib/stats/proportions.ts',
      'src/lib/stats/paired-tests.ts',
      'src/lib/stats/roc-compare.ts',
      'src/lib/stats/normal.ts',
    ];
    for (const f of files) {
      const src = readFileSync(join(__dirname, '..', f), 'utf8');
      expect(src, f).not.toMatch(
        /@tauri-apps|__TAURI|isTauri|isDesktop|\bwindow\.|\bnavigator\.|\bdocument\./
      );
    }
  });
});

// Re-pinned when D2 (#280) added `slideIds` to the plan schema: the plan and lock hashes inside the
// results changed, and every other byte of the results stayed identical (checked against the S2 branch).
// Re-pinned for S3: the plan gained `delongMinPerClass` and `endpoints.*.target`, so the plan and lock hashes
// changed, and the results gained `aggregation: null` and `delongMinPerClass: 10`. Every other byte is
// identical to the results on 1e9bd85 (diffed as JSON).
// Re-pinned for H1: the plan gained `detection`, so the plan and lock hashes changed, and the results gained
// `detection: null`. Every other byte is identical to the results on 53fbc09 (diffed as JSON).
// Re-pinned again when #286 added `slideDisplay`: again only `planSha256` and `lockSha256` changed
// (the results JSON diffed against the branch without the field).
const PINNED_DIGEST = 'c5ffb496be9b86ab5984f3c126a2710dd32d7ce5b5c1b3822aa5790f67e36c7e';
