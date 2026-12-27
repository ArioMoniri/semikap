/**
 * Pathology results through the D2 slide import (#258 S3; the S2 follow-ups:
 * run pathology through `joinSlideStudy`, not hand-built units, and support
 * the plan's `aggregation`).
 *
 * Data: tests/fixtures/pathology-eval, nine made-up slides of six made-up
 * patients (see its README). Counts are worked out by hand below from the
 * fixture files. Wilson intervals: statsmodels 0.15.0
 * `proportion_confint(x, n, alpha=0.05, method='wilson')`. Exact McNemar:
 * statsmodels `mcnemar([[0, b], [c, 0]], exact=True).pvalue`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy, type SlideStudy } from '../src/lib/pathology/eval/slide-study';
import type { PickedTable } from '../src/lib/pathology/eval/table';
import { draftPlan, type AggregationPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeStudyResults, type ProportionMeasure, type StudyResults } from '../src/lib/results/engine';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-eval';
const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ctx: StudyContext = { actor: 'Dr P', now: '2026-12-27T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const picked = (name: string): PickedTable => ({ name, bytes: readFileSync(`${DIR}/${name}`) });

function plan(aggregation: AggregationPlan | null): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Colon biopsy triage, made-up cohort',
      domain: 'pathology',
      intendedUse: 'Flag H&E colon slides with suspected adenocarcinoma for priority review.',
      population: { description: 'Made-up slides', sites: ['site-1', 'site-2'] },
      products: [
        { id: 'A', name: 'Product A', version: '1.0' },
        { id: 'B', name: 'Product B', version: '2.0' },
      ],
      productUnderTest: 'A',
    }),
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
    ],
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    aggregation,
  };
}

async function slideStudy(p: AnalysisPlan): Promise<SlideStudy> {
  const ids = p.slideIds!;
  return joinSlideStudy(
    {
      manifest: await parseSlideManifest(picked('slides.csv'), SALT, ids),
      reference: await parseSlideReference(picked('reference.csv'), SALT),
      outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A'), await parseSlideScores(picked('product-b.tsv'), SALT, 'B')],
    },
    p,
  );
}

async function results(aggregation: AggregationPlan | null): Promise<StudyResults> {
  const p = plan(aggregation);
  const s = await slideStudy(p);
  const study = await lockStudy(await createStudy(p, ctx), s.fingerprint!, ctx);
  return computeStudyResults(study, s.units, { ...ctx, slides: s.slides });
}

/** Wilson bounds to 8 decimals (as tests/results-engine.test.ts): the normal quantile is computed, so a late digit may differ from SciPy's. */
const r8 = (v: number | null) => (v === null ? null : Math.round(v * 1e8) / 1e8);
const prop = (m: ProportionMeasure | null) => ({ x: m!.numerator, n: m!.denominator, low: r8(m!.wilson.low), high: r8(m!.wilson.high), unit: m!.unit });
const w = (low: number, high: number) => ({ low: r8(low), high: r8(high) });

describe('pathology per slide, through joinSlideStudy', () => {
  it('counts every slide with a reference, and labels the unit "slide"', async () => {
    const r = await results(null);
    expect(r.unitLevel).toBe('slide');
    expect(r.aggregation).toBeNull();
    // SL-0008 has no reference: left out, counted.
    expect(r.units).toMatchObject({ total: 9, noReference: 1, withReference: 8, positive: 4, negative: 4, clusters: 5 });
    const a = r.products[0]!.analyses[0]!;
    // A at 0.5: SL-0001 0.91, SL-0003 0.77, SL-0005 0.64 found; SL-0006 0.33 missed. No negative reaches 0.5.
    expect(prop(a.sensitivity)).toEqual({ x: 3, n: 4, ...w(0.30064184258240184, 0.9544127391902995), unit: 'slide' });
    expect(prop(a.specificity)).toEqual({ x: 4, n: 4, ...w(0.5101091635454025, 1), unit: 'slide' });
    expect(a.sensitivity!.label).toBe('Sensitivity');
    expect(a.falseAlarmRate!.label).toBe('False alarms per negative slide');
    // B gave no output for SL-0006 (reference positive): a miss under intention-to-diagnose, left out when excluded.
    const b = r.products[1]!;
    expect(b.failures).toEqual({ positive: 1, negative: 0 });
    expect(prop(b.analyses[0]!.sensitivity)).toMatchObject({ x: 3, n: 4 });
    expect(b.analyses[1]!.role).toBe('sensitivity-analysis');
    expect(prop(b.analyses[1]!.sensitivity)).toMatchObject({ x: 3, n: 3 });
  });
});

describe('aggregation (plan field; S2 follow-up 2)', () => {
  it('max to patient: one unit per patient, any positive slide makes the patient positive', async () => {
    const r = await results({ to: 'patient', rule: 'max' });
    expect(r.unitLevel).toBe('patient');
    expect(r.aggregation).toEqual({ to: 'patient', rule: 'max', slides: 9 });
    // P-01 (slides 1-3) and P-03 (5-6) positive; P-02, P-04, P-06 negative; P-05 only has SL-0008, no reference.
    expect(r.units).toMatchObject({ total: 6, noReference: 1, withReference: 5, positive: 2, negative: 3, clusters: 5, severalUnitsPerCluster: false });
    const a = r.products[0]!.analyses[0]!;
    expect(prop(a.sensitivity)).toEqual({ x: 2, n: 2, ...w(0.342380227506653, 1), unit: 'patient' });
    expect(prop(a.specificity)).toEqual({ x: 3, n: 3, ...w(0.43850296824495444, 1), unit: 'patient' });
    expect(prop(a.falseAlarmsPer100)).toMatchObject({ x: 0, n: 5 });
    expect(a.falseAlarmsPer100!.wilson.high).toBeCloseTo(43.448246478317487, 7);
    expect(a.falseAlarmsPer100!.label).toBe('False alarms per 100 patients');
    expect(a.sensitivity!.denominatorLabel).toBe('reference-positive patients');
    // B has no output for SL-0006, so P-03 has no output: a miss under intention-to-diagnose.
    expect(prop(r.products[1]!.analyses[0]!.sensitivity)).toEqual({ x: 1, n: 2, ...w(0.09453120573423068, 0.9054687942657693), unit: 'patient' });
    expect(prop(r.products[1]!.analyses[1]!.sensitivity)).toEqual({ x: 1, n: 1, ...w(0.2065493143772374, 1), unit: 'patient' });
    // Paired on positives: A right on both, B on P-01 only: b = 1, c = 0, exact p = 1 (statsmodels).
    const m = r.vendorPairs[0]!.analyses[0]!.mcnemar!.positives!;
    expect([m.n, m.bothCorrect, m.onlyA, m.onlyB, m.neither]).toEqual([2, 1, 1, 0, 0]);
    expect(m.pExact).toBe(1);
    // Two positives: below the plan's DeLong minimum of 10 per class.
    expect(r.vendorPairs[0]!.analyses[0]!.auc!.delongReason).toContain('at least 10 reference-positive and 10 reference-negative patients; this has 2 and 3');
  });

  it('mean to case: C-04 (0.64 and 0.33, mean 0.485) falls below the threshold that max would pass', async () => {
    const mean = await results({ to: 'case', rule: 'mean' });
    const max = await results({ to: 'case', rule: 'max' });
    expect(mean.unitLevel).toBe('case');
    // Seven cases; C-06 (SL-0008) has no reference. C-01 and C-02 are both of P-01: one cluster.
    expect(mean.units).toMatchObject({ total: 7, withReference: 6, positive: 3, negative: 3, clusters: 5, severalUnitsPerCluster: true });
    expect(prop(mean.products[0]!.analyses[0]!.sensitivity)).toEqual({ x: 2, n: 3, ...w(0.2076596008020477, 0.9385080552796037), unit: 'case' });
    expect(prop(max.products[0]!.analyses[0]!.sensitivity)).toEqual({ x: 3, n: 3, ...w(0.43850296824495444, 1), unit: 'case' });
    // Two cases of one patient: the patient bootstrap interval is primary.
    expect(mean.products[0]!.analyses[0]!.sensitivity!.primaryInterval).toBe('cluster-bootstrap');
  });

  it('any-positive gives the calls of max', async () => {
    const any = await results({ to: 'patient', rule: 'any-positive' });
    const max = await results({ to: 'patient', rule: 'max' });
    expect(any.products).toEqual(max.products);
  });

  it('is order-independent: shuffled slide units give the same numbers', async () => {
    const p = plan({ to: 'case', rule: 'mean' });
    const s = await slideStudy(p);
    const study = await lockStudy(await createStudy(p, ctx), s.fingerprint!, ctx);
    const a = computeStudyResults(study, s.units, { ...ctx, slides: s.slides });
    const b = computeStudyResults(study, [...s.units].reverse(), { ...ctx, slides: [...s.slides].reverse() });
    expect(b).toStrictEqual(a);
  });
});
