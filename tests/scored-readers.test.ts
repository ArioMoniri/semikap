/**
 * Readers against the product on a scored endpoint (#288 E4).
 *
 * External references: tests/fixtures/readers-scored/refs.json, written by
 * `Rscript scripts/stats_refs_e4.R` (R 4.3.3) from the made-up tables beside
 * it (ki67-readers.csv, her2-readers.csv: a reference, a product and three
 * readers; pure numbers, no images):
 * - each reader and the product against the reference: Lin's CCC (epiR
 *   3.0.3's epi.ccc, sourced), ICC(A,1) (irr 0.85 `icc`), the Bland–Altman
 *   bias and SD (base R); weighted and unweighted kappa (irr `kappa2`);
 * - the comparison on the slides with a reference, the product and every
 *   reader: product − readers' mean, for CCC, ICC(A,1), weighted kappa, and
 *   sensitivity and specificity at the primary cut-off;
 * - inter-reader agreement: ICC(A,1) across the three readers (irr `icc`),
 *   Fleiss' kappa (irr `kappam.fleiss`).
 * The joint bootstrap of the differences is checked against E9's exhaustive
 * reference in tests/exhaustive-bootstrap.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { scoringWords, type ReaderComparisonPlan, type ScoringPlan } from '../src/lib/plan/scoring';
import { createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeStudyResults, resultsDigest, type StudyResults } from '../src/lib/results/engine';
import { slideQcPage } from '../src/lib/results/format-slide-qc';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'readers-scored');
type Each = Record<string, { n: number; ccc?: number; icc?: number; bias?: number; sd?: number; weighted?: number; unweighted?: number }>;
type OnCommon = Record<string, Record<string, number>>;
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as {
  ki67: { each: Each; common: number; onCommon: OnCommon; difference: Record<'ccc' | 'icc' | 'sensitivity' | 'specificity', number>; interReader: { slides: number; icc: number; low: number; high: number } };
  her2: { each: Each; common: number; onCommon: OnCommon; difference: Record<'weighted' | 'sensitivity' | 'specificity', number>; interReader: { slides: number; fleiss: number } };
};
const READERS = [
  { id: 'R1', name: 'Reader 1' },
  { id: 'R2', name: 'Reader 2' },
  { id: 'R3', name: 'Reader 3' },
];
const HER2_LEVELS = ['0', '1+', '2+', '3+'];

function units(name: 'ki67' | 'her2'): EvalUnit[] {
  const [, ...lines] = readFileSync(join(FIX, `${name}-readers.csv`), 'utf8').trim().split('\n');
  const v = (t: string | undefined) => (t === undefined || t === '' ? null : name === 'ki67' ? Number(t) : HER2_LEVELS.indexOf(t));
  return lines.map((l) => {
    const [slide, patient, ref, prod, r1, r2, r3] = l.split(',');
    return { unitId: slide!, clusterId: patient!, level: 'slide', strata: {}, reference: { positive: null, score: v(ref) }, scores: { A: v(prod) }, readerScores: { R1: v(r1), R2: v(r2), R3: v(r3) } };
  });
}

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
const DATA = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

const BASE = {
  platform: 'Automated stainer, laboratory protocol 4',
  method: 'global' as const,
  region: { source: 'whole-slide' as const, label: null, annotationSha256: null },
};
const KI67: ScoringPlan = {
  ...BASE,
  marker: 'ki67',
  antibody: { clone: 'MIB-1' },
  tissue: 'Breast, invasive carcinoma, core biopsy',
  guideline: { id: 'ikwg-ki67', year: 2021 },
  scale: { kind: 'continuous', measure: 'percent-positive-cells', min: 0, max: 100, cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 30, equalGoes: 'upper' }], differences: { kind: 'absolute', logOffset: null } },
  primaryCutoff: 1,
  readers: { readers: READERS, comparison: 'ccc' },
};
const HER2: ScoringPlan = {
  ...BASE,
  marker: 'her2',
  antibody: { clone: '4B5' },
  tissue: 'Breast, invasive carcinoma, core biopsy',
  guideline: { id: 'asco-cap-her2', year: 2018 },
  scale: { kind: 'ordinal', levels: HER2_LEVELS, cutoffs: ['1+', '3+'], weights: 'quadratic' },
  primaryCutoff: 0,
  readers: { readers: READERS, comparison: 'weighted-kappa' },
};

function plan(scoring: ScoringPlan, over: Partial<AnalysisPlan> = {}): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Immunostain scores with readers, local check',
      domain: 'pathology',
      intendedUse: 'Score an immunostain on biopsies.',
      population: { description: 'Made-up biopsies', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring,
    ...over,
  };
}

async function results(p: AnalysisPlan, us: readonly EvalUnit[]): Promise<StudyResults> {
  expect(validatePlan(p)).toEqual([]);
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e4' }), DATA, ctx);
  return computeStudyResults(s, us, ctx);
}

/** The app's normal and F quantiles agree with R's to about 1e-9 (tests/scored-continuous.test.ts). */
const Q = 8;

describe('readers against the product, continuous (Ki-67 %)', () => {
  it('each reader and the product against the reference, with the E2 engine (R: epi.ccc, irr icc, base R)', async () => {
    const r = await results(plan(KI67), units('ki67'));
    const rd = r.scored!.readers!;
    expect(rd.readers.map((x) => [x.readerId, x.name])).toEqual(READERS.map((x) => [x.id, x.name]));
    for (const x of rd.readers) {
      const want = REFS.ki67.each[x.readerId]!;
      const c = x.continuous!;
      expect(c.n, x.readerId).toBe(want.n);
      expect(c.ccc.estimate).toBeCloseTo(want.ccc!, 13);
      expect(c.icc.estimate).toBeCloseTo(want.icc!, 12);
      expect(c.bias.estimate).toBeCloseTo(want.bias!, 12);
      expect(c.sd).toBeCloseTo(want.sd!, 12);
      expect(x.ordinal).toBeUndefined();
    }
    const prod = r.scored!.products[0]!.continuous!;
    expect(prod.ccc.estimate).toBeCloseTo(REFS.ki67.each['product']!.ccc!, 13);
    // R3 has no score on S20 (which the product also misses): 1 slide with a reference and no reader score.
    expect(rd.readers.map((x) => x.failures)).toEqual([0, 0, 1]);
  });

  it('the comparisons on the slides every source scored: the primary metric at the primary cut-off first, then the pre-specified CCC', async () => {
    const r = await results(plan(KI67), units('ki67'));
    const cs = r.scored!.readers!.comparisons;
    expect(cs.map((x) => [x.measure, x.role])).toEqual([
      ['sensitivity', 'primary'],
      ['specificity', 'secondary'],
      ['ccc', 'pre-specified'],
    ]);
    for (const x of cs) {
      expect(x.n).toBe(REFS.ki67.common);
      expect(x.productId).toBe('A');
      expect(x.bootstrap).toMatchObject({ method: 'cluster-bootstrap', resampled: 'patient', units: REFS.ki67.common, estimable: true });
    }
    expect(cs[0]!.difference).toBeCloseTo(REFS.ki67.difference.sensitivity, 14);
    expect(cs[1]!.difference).toBeCloseTo(REFS.ki67.difference.specificity, 14);
    expect(cs[2]!.difference).toBeCloseTo(REFS.ki67.difference.ccc, 13);
    expect(cs[2]!.product).toBeCloseTo(REFS.ki67.onCommon['product']!['ccc']!, 13);
    for (const v of cs[2]!.readers) expect(v.value, v.readerId).toBeCloseTo(REFS.ki67.onCommon[v.readerId]!['ccc']!, 13);
    expect(cs[2]!.readersMin).toBe(Math.min(...cs[2]!.readers.map((v) => v.value!)));
  });

  it('the plan’s ICC(A,1) comparison, and the specificity first when the plan’s primary endpoint is specificity', async () => {
    const icc = await results(plan({ ...KI67, readers: { readers: READERS, comparison: 'icc-a1' } }), units('ki67'));
    expect(icc.scored!.readers!.comparisons[2]!.measure).toBe('icc-a1');
    expect(icc.scored!.readers!.comparisons[2]!.difference).toBeCloseTo(REFS.ki67.difference.icc, 12);
    const specFirst = await results(
      plan(KI67, { endpoints: { primary: { id: 'primary', metric: 'specificity', productId: 'A', target: null }, secondary: [] } }),
      units('ki67'),
    );
    expect(specFirst.scored!.readers!.comparisons.map((x) => [x.measure, x.role]).slice(0, 2)).toEqual([
      ['specificity', 'primary'],
      ['sensitivity', 'secondary'],
    ]);
  });

  it('inter-reader agreement as context: ICC(A,1) across the three readers (irr icc)', async () => {
    const ir = (await results(plan(KI67), units('ki67'))).scored!.readers!.interReader;
    expect(ir).toMatchObject({ method: 'icc-a1', slides: REFS.ki67.interReader.slides });
    expect(ir.estimate).toBeCloseTo(REFS.ki67.interReader.icc, 12);
    expect(ir.interval!.low).toBeCloseTo(REFS.ki67.interReader.low, Q);
    expect(ir.interval!.high).toBeCloseTo(REFS.ki67.interReader.high, Q);
  });
});

describe('readers against the product, ordinal (HER2)', () => {
  it('each reader and the product: weighted and unweighted kappa (irr kappa2), with the E3 engine', async () => {
    const r = await results(plan(HER2), units('her2'));
    for (const x of r.scored!.readers!.readers) {
      const want = REFS.her2.each[x.readerId]!;
      expect(x.ordinal!.n, x.readerId).toBe(want.n);
      expect(x.ordinal!.weighted.estimate).toBeCloseTo(want.weighted!, 13);
      expect(x.ordinal!.unweighted.estimate).toBeCloseTo(want.unweighted!, 13);
    }
    expect(r.scored!.products[0]!.ordinal!.weighted.estimate).toBeCloseTo(REFS.her2.each['product']!.weighted!, 13);
  });
  it('the comparisons: sensitivity and specificity at 1+, then weighted kappa; inter-reader Fleiss’ kappa (irr kappam.fleiss)', async () => {
    const r = await results(plan(HER2), units('her2'));
    const cs = r.scored!.readers!.comparisons;
    expect(cs.map((x) => x.measure)).toEqual(['sensitivity', 'specificity', 'weighted-kappa']);
    expect(cs[0]!.difference).toBeCloseTo(REFS.her2.difference.sensitivity, 14);
    expect(cs[1]!.difference).toBeCloseTo(REFS.her2.difference.specificity, 14);
    expect(cs[2]!.difference).toBeCloseTo(REFS.her2.difference.weighted, 13);
    expect(cs.every((x) => x.n === REFS.her2.common)).toBe(true);
    const ir = r.scored!.readers!.interReader;
    expect(ir).toMatchObject({ method: 'fleiss-kappa', slides: REFS.her2.interReader.slides });
    expect(ir.estimate).toBeCloseTo(REFS.her2.interReader.fleiss, 13);
    expect(ir.interval).toMatchObject({ method: 'gwet-linearised' });
  });
});

describe('the plan and the results', () => {
  it('a plan without readers hashes as before and has no readers in its results; the readers are shown in words', async () => {
    const none = plan({ ...KI67, readers: undefined } as ScoringPlan);
    delete (none.scoring as { readers?: unknown }).readers;
    expect('readers' in none.scoring!).toBe(false);
    expect(await planSha256(none)).not.toBe(await planSha256(plan(KI67)));
    const r = await results(none, units('ki67'));
    expect('readers' in r.scored!).toBe(false);
    const w = scoringWords(KI67).find((x) => x.label === 'Readers')!.text;
    expect(w).toBe('Reader 1, Reader 2, Reader 3. Pre-specified comparison: the product’s Lin’s CCC minus the readers’ mean Lin’s CCC, on the slides every reader and the product scored');
  });
  it('refuses a reader id used twice or taken by a product, too few readers, and a comparison that does not fit the scale', () => {
    const bad = (readers: ReaderComparisonPlan, s: ScoringPlan = KI67) => validatePlan(plan({ ...s, readers }));
    expect(bad({ readers: [READERS[0]!, { id: 'R1', name: 'Reader 9' }], comparison: 'ccc' })).toContain('scoring.readers: a reader id is used twice');
    expect(bad({ readers: [{ id: 'A', name: 'Reader 1' }, READERS[1]!], comparison: 'ccc' })).toContain('scoring.readers: "A" is a product id; give each reader its own id');
    expect(bad({ readers: [READERS[0]!], comparison: 'ccc' })).toContain('scoring.readers.readers needs at least 2 items');
    expect(bad({ readers: READERS, comparison: 'weighted-kappa' })).toContain('scoring.readers.comparison: weighted kappa is for an ordinal scale; use ccc or icc-a1');
    expect(bad({ readers: READERS, comparison: 'ccc' }, HER2)).toContain('scoring.readers.comparison: an ordinal scale is compared by weighted kappa');
  });
  it('shuffled slides give the same results to the last digit; no p-value anywhere', async () => {
    const a = await results(plan(HER2), units('her2'));
    const b = await results(plan(HER2), [...units('her2')].reverse());
    expect(b).toStrictEqual(a);
    expect(await resultsDigest(b)).toBe(await resultsDigest(a));
    expect(a.scored!.readers!.comparisons.every((x) => x.bootstrap.pValue === null)).toBe(true);
  });
});

describe('with slide QC (#288 E7): readers against the product with and without the flagged slides', () => {
  it('each QC view carries the comparison computed by the same engine run on its slides; the verdict rule is unchanged', async () => {
    // The QC reference flags S11 to S14 (blur); a QC product Q gives no flags. Every slide is assessed.
    const flaggedIds = new Set(['S11', 'S12', 'S13', 'S14']);
    const withQc = units('ki67').map((u) => ({
      ...u,
      slideQc: { reference: [{ tile: null, flags: flaggedIds.has(u.unitId) ? ['blur'] : [] }], products: { Q: [{ tile: null, flags: [] }] } },
    }));
    const p = plan(KI67, {
      slideQc: { products: [{ id: 'Q', name: 'QC product', version: '1' }], flagClasses: ['blur'], unit: 'slide', tileSizePx: null, reference: { description: 'one pathologist' }, mainEndpoint: { primary: 'all-slides' } },
    });
    const r = await results(p, withQc);
    const [all, without] = r.slideQc!.mainEndpoint.views;
    // The all-slides view is the study's own run: its comparison is the readers section's, to the digit.
    expect(all!.readers).toEqual(r.scored!.readers!.comparisons);
    // Without the flagged slides: the same as a study of the other slides alone.
    const alone = await results(plan(KI67), units('ki67').filter((u) => !flaggedIds.has(u.unitId)));
    expect(without!.readers).toEqual(alone.scored!.readers!.comparisons);
    expect(without!.readers![0]!.n).toBe(REFS.ki67.common - 4);
    // The verdict is read from the plan's primary view, as before; the views add no verdict of their own.
    expect(all!.primary).toBe(true);
    expect(r.endpoints).toEqual((await results(plan(KI67), units('ki67'))).endpoints);
    // A plan without readers: the views carry none.
    const none = { ...KI67 };
    delete none.readers;
    const nr = await results(plan(none, { slideQc: p.slideQc }), withQc);
    expect(nr.slideQc!.mainEndpoint.views.every((v) => !('readers' in v))).toBe(true);
    // On the page, each view lists the comparison as the readers section words it.
    const pageQc = slideQcPage(r.slideQc!, r.alpha, { names: new Map([['A', 'Product A']]), cutText: ' at the 30% cut-off' });
    expect(pageQc.main.views.map((v) => v.readers!.measures.map((m) => m.id))).toEqual([
      ['qc:main:all-slides:readers:A:sensitivity', 'qc:main:all-slides:readers:A:specificity', 'qc:main:all-slides:readers:A:ccc'],
      ['qc:main:without-flagged:readers:A:sensitivity', 'qc:main:without-flagged:readers:A:specificity', 'qc:main:without-flagged:readers:A:ccc'],
    ]);
    expect(pageQc.main.views[1]!.readers!.measures[0]!.shown.n).toMatch(/^15 slides with a reference, Product A’s score and every reader’s/);
  });
});
