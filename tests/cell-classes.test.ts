/**
 * Class-aware cell-level matching for immunostains (#288 E5): every
 * reference and product point is a positive, negative or excluded cell.
 *
 * External references: tests/fixtures/cell-classes/refs.json, written by
 * `Rscript scripts/stats_refs_e5.R` (R 4.3.3; irr 0.85, BlandAltmanLeh 0.3.1,
 * jsonlite 2.1.0, epiR 3.0.3's R/epi.ccc.R sourced) from counts.csv, the counts
 * the matching must give on the made-up fixture by its construction alone
 * (`python3 -I scripts/make_fixture_e5.py`, which also writes units.json: 7
 * slides of 5 patients, no image and no patient data). Per statistic:
 * - per-class detection sensitivity and PPV, and class agreement of the
 *   matched pairs: Wilson from `prop.test(correct = FALSE)`;
 * - false positives of a class per mm² of tissue: the ratio of sums, the
 *   per-slide median, and Garwood from `qchisq`;
 * - the index agreement: Bland–Altman in base R (checked against
 *   BlandAltmanLeh), the Student-t and Bland & Altman (1999) intervals by
 *   hand, Lin's CCC and its Fisher-z interval from epiR's `epi.ccc`, ICC(A,1)
 *   from irr's `icc(model = "twoway", type = "agreement", unit = "single")`.
 *   What depends on the app's normal quantile agrees to about 1e-9, as in E2.
 * The bootstrap intervals are checked against the exhaustive reference in
 * tests/exhaustive-bootstrap.test.ts. The hand-worked cases are worked out in
 * the comments next to them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding } from '../src/lib/geometry/types';
import { classOfValue, readClassProperty, type CellClassPlan } from '../src/lib/plan/cell-classes';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { classifyChange, planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { resultsView } from '../src/lib/plan/gate';
import { amendStudy, createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import type { CellClassResults } from '../src/lib/results/cell-classes';
import { detectionResults, findingOutcomes } from '../src/lib/results/detection';
import { computeStudyResults, ResultsInputError, resultsDigest } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'cell-classes');
const UNITS = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
type W = { x: number; n: number; estimate: number | null; low: number | null; high: number | null };
type Ba = { n: number; bias: number; sd: number; z: number; loaLow: number; loaHigh: number; biasCi: [number, number]; loaLowCi: [number, number]; loaHighCi: [number, number] };
interface AnalysisRef {
  slides: number;
  byClass: { class: string; sensitivity: W; ppv: W; falsePositives: { k: number; area: number; estimate: number; low: number; high: number; median: number; perSlide: number } }[];
  confusion?: number[][];
  classAgreement?: W;
}
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as {
  alpha: number;
  analyses: Record<'class-blind' | 'same-class', Record<'intention-to-diagnose' | 'exclude', AnalysisRef>>;
  index: { slides: string[]; reference: number[]; product: number[]; leftOut: number; limits: Ba; ccc: { estimate: number; low: number; high: number; pearson: number }; icc: { estimate: number; low: number; high: number } };
};

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

const CLASSES: CellClassPlan = {
  property: 'classification.name',
  values: { positive: ['Positive', 'Tumor: Positive'], negative: ['Negative'], excluded: ['Stroma', 'Lymphocyte'] },
  matching: 'class-blind',
  index: 'positive-of-positive-and-negative',
  primary: 'index-agreement',
};

/** A Ki-67 cell detection plan: points within 4 µm on 0.5 µm pixels, greedy by score, duplicates ignored. */
function plan(classes: CellClassPlan | null = CLASSES, over: Partial<AnalysisPlan> = {}): AnalysisPlan {
  const p = draftPlan({
    title: 'Ki-67 cell detection, made-up cohort',
    domain: 'pathology',
    intendedUse: 'Count Ki-67 positive and negative tumour nuclei on breast biopsies.',
    population: { description: 'Made-up biopsies', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    endpoints: { primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [] },
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    matching: {
      criterion: 'centre-distance',
      threshold: 4,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: 0.5, y: 0.5, source: 'file' },
      ignoreLabels: [],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: {
      tissue: { source: 'tissue-model', modelSha256: h('b'), modelThreshold: 0.5 },
      areaMm2: 1,
      froc: null,
      counts: null,
      ...(classes ? { cellClasses: classes } : {}),
    },
    bootstrap: { resamples: 500, seed: 20261228, cluster: 'patient' },
    ...over,
  };
}

async function locked(p: AnalysisPlan, units: readonly EvalUnit[] = UNITS) {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e5' }), DATA, ctx);
  return computeStudyResults(s, units, ctx);
}

async function classes(p: AnalysisPlan, units: readonly EvalUnit[] = UNITS, i = 0): Promise<CellClassResults> {
  const r = await locked(p, units);
  const a = r.detection!.products[0]!.analyses[i]!;
  expect(a.classes).toBeDefined();
  return a.classes!;
}

// ---------------------------------------------------------------------------
// Hand-made slides
// ---------------------------------------------------------------------------

const IMG = { kind: 'slide-level0', slideKey: 'k', dims: [10000, 10000], mppX: 0.5, mppY: 0.5, mppSource: 'file', reader: 'tamias' } as const;
let n = 0;
const cell = (product: string, x: number, y: number, label: string | undefined, score?: number): Finding => ({
  id: `${product}-${String(n++).padStart(4, '0')}`,
  image: IMG,
  shape: { kind: 'point', x, y },
  ...(label === undefined ? {} : { label }),
  ...(score === undefined ? {} : { score }),
  product,
  version: '1',
  source: { format: 'geojson', fileSha256: h('c'), index: n },
});
const ref = (x: number, label: string | undefined) => cell('reference', x, 0, label);
const prod = (x: number, label: string | undefined, score = 0.9) => cell('A', x, 0, label, score);

function slide(id: string, patient: string, refs: Finding[], preds: Finding[] | null): EvalUnit {
  return {
    unitId: id,
    clusterId: patient,
    level: 'slide',
    strata: {},
    reference: { positive: refs.length > 0, findings: refs },
    scores: { A: preds === null ? null : 0.9 },
    ...(preds === null ? {} : { findings: { A: preds } }),
    tissue: { maskPixels: 15625, mpp: { x: 0.5, y: 0.5, source: 'file' }, downsample: { x: 16, y: 16 }, source: 'tissue-model', sha256: h('b'), threshold: 0.5 },
  };
}

/** Run the plan on hand-made slides, without the lock (detectionResults reads the plan as given). */
function run(units: EvalUnit[], over: Partial<CellClassPlan> = {}, i = 0): CellClassResults {
  const p = plan({ ...CLASSES, ...over });
  expect(validatePlan(p)).toEqual([]);
  return detectionResults(p, units)!.products[0]!.analyses[i]!.classes!;
}

const sens = (c: CellClassResults) => c.byClass.map((b) => `${b.sensitivity.numerator}/${b.sensitivity.denominator}`);
const ppv = (c: CellClassResults) => c.byClass.map((b) => `${b.ppv.numerator}/${b.ppv.denominator}`);
const fps = (c: CellClassResults) => c.byClass.map((b) => b.falsePositives.numerator);

describe('cell classes in the plan (#288 E5)', () => {
  it('a plan with cell classes validates; one without has no key and hashes as before', async () => {
    expect(validatePlan(plan())).toEqual([]);
    const without = plan(null);
    expect('cellClasses' in without.detection!).toBe(false);
    expect(validatePlan(without)).toEqual([]);
    // Computed with the code of the base branch, before cell classes existed (the same plan, the same bytes).
    expect(await planSha256(without)).toBe('06c64e116161a3cfa971659a307fbd9b5bf476fe9233760d8963e3951390d1de');
    expect(await planSha256(plan())).not.toBe(await planSha256(without));
  });

  it('refuses null, a value listed twice or for two classes, a value that is also an area to ignore, and class agreement as primary with same-class matching', () => {
    const bad = (cc: unknown, over: Partial<AnalysisPlan> = {}) => {
      const p = plan(null, over);
      return validatePlan({ ...p, detection: { ...p.detection!, cellClasses: cc } });
    };
    expect(bad(null)).toEqual(['detection.cellClasses: leave it out when the points have no class']);
    expect(bad({ ...CLASSES, values: { ...CLASSES.values, positive: [] } })).toEqual(['detection.cellClasses.values.positive: list at least one value for a positive cell']);
    expect(bad({ ...CLASSES, values: { ...CLASSES.values, negative: [] } })).toEqual(['detection.cellClasses.values.negative: list at least one value for a negative cell']);
    expect(bad({ ...CLASSES, values: { ...CLASSES.values, excluded: ['Stroma', 'Negative'] } })).toEqual(['detection.cellClasses.values: the value "Negative" is listed for both negative and excluded']);
    expect(bad({ ...CLASSES, values: { ...CLASSES.values, negative: ['Negative', ' Negative'] } })).toEqual(['detection.cellClasses.values: the value "Negative" is listed twice']);
    expect(bad(CLASSES, { matching: { ...plan().matching!, ignoreLabels: ['Stroma'] } })).toEqual([
      'detection.cellClasses.values: "Stroma" is also an area to ignore (matching.ignoreLabels); a value is a cell class or an area to ignore, not both',
    ]);
    expect(bad({ ...CLASSES, matching: 'same-class', primary: 'class-agreement' })).toEqual([
      'detection.cellClasses.primary: with same-class matching every matched pair agrees on class, so class agreement cannot be primary',
    ]);
    expect(bad({ ...CLASSES, property: 'classification..name' })).toEqual(['detection.cellClasses.property: name a properties key, with dots only between keys (classification.name)']);
    expect(bad({ ...CLASSES, matching: 'nearest' })).toEqual(['detection.cellClasses.matching must be one of class-blind, same-class']);
    expect(bad({ ...CLASSES, colour: 'brown' })).toEqual(['detection.cellClasses.colour is not a plan field']);
  });

  it('adding, changing or removing the cell classes after the lock is an amendment', async () => {
    const dataSha256 = h('d');
    const prev = { plan: plan(null), data: DATA, dataSha256 };
    expect(classifyChange(prev, { plan: plan(), data: DATA, dataSha256 })).toEqual({ kind: 'amendment', changedFields: ['detection'], newStudyBecause: [] });
    expect(classifyChange({ plan: plan(), data: DATA, dataSha256 }, { plan: plan({ ...CLASSES, matching: 'same-class' }), data: DATA, dataSha256 }).kind).toBe('amendment');
    expect(classifyChange({ plan: plan(), data: DATA, dataSha256 }, prev).kind).toBe('amendment');
    const s = await lockStudy(await createStudy(plan(null), { ...ctx, id: 'study_e5a' }), DATA, ctx);
    const amended = await amendStudy(s, { plan: { ...s.versions[0]!.plan, detection: { ...s.versions[0]!.plan.detection!, cellClasses: CLASSES } }, data: DATA, reason: 'Read the class of each cell.' }, ctx);
    expect(amended.versions).toHaveLength(2);
  });

  it('reads the class property, with a dot into an object, and maps file values to classes', () => {
    expect(readClassProperty({ classification: { name: 'Positive' } }, 'classification.name')).toBe('Positive');
    expect(readClassProperty({ class: 'Negative' }, 'class')).toBe('Negative');
    expect(readClassProperty({ classification: 'Positive' }, 'classification.name')).toBeUndefined();
    expect(readClassProperty(null, 'class')).toBeUndefined();
    expect(classOfValue(CLASSES, ' Tumor: Positive ')).toBe('positive');
    expect(classOfValue(CLASSES, 'Lymphocyte')).toBe('excluded');
    expect(classOfValue(CLASSES, 'negative')).toBeNull();
  });
});

describe('class-aware matching, worked by hand (#288 E5)', () => {
  // Reference cells: positive at x = 0, negative at 100, excluded at 200 (px, 0.5 µm per px, so 50 µm apart).
  // Product cells: positive at 2 (1 µm from the positive cell), positive at 101 (0.5 µm from the negative
  // cell), excluded at 203, and a negative one at 500, far from all.
  const units = () => [slide('s1', 'p1', [ref(0, 'Positive'), ref(100, 'Negative'), ref(200, 'Stroma')], [prod(2, 'Positive'), prod(101, 'Positive', 0.8), prod(203, 'Stroma', 0.7), prod(500, 'Negative', 0.6)])];

  it('class-blind: three matched pairs, one with a class error; one false positive', () => {
    const c = run(units());
    // Pairs: positive→positive, negative→positive, excluded→excluded.
    expect(c.confusion).toEqual({
      counts: [
        [1, 0, 0],
        [1, 0, 0],
        [0, 0, 1],
      ],
      pairs: 3,
    });
    expect(c.classAgreement!.numerator).toBe(2);
    expect(c.classAgreement!.denominator).toBe(3);
    expect(c.classAgreement!.estimate).toBeCloseTo(2 / 3, 15);
    // Every reference cell is found; PPV by the product's class: 2 of 2 positive, 0 of 1 negative (the far one), 1 of 1 excluded.
    expect(sens(c)).toEqual(['1/1', '1/1', '1/1']);
    expect(ppv(c)).toEqual(['2/2', '0/1', '1/1']);
    expect(fps(c)).toEqual([0, 1, 0]);
    // Index: reference 1 positive of 2 = 50%; product 2 positive of 3 (the excluded cell left out) = 66.7%.
    expect(c.index.agreement.n).toBe(1);
    expect(c.index.agreement.bias.estimate).toBeCloseTo(100 * (2 / 3) - 50, 12);
  });

  it('same-class: the positive cell on the negative reference cell is a false positive and that cell a miss', () => {
    const c = run(units(), { matching: 'same-class' });
    expect(sens(c)).toEqual(['1/1', '0/1', '1/1']);
    expect(ppv(c)).toEqual(['1/2', '0/1', '1/1']);
    expect(fps(c)).toEqual([1, 1, 0]);
    expect(c.confusion.counts).toEqual([
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 1],
    ]);
    expect(c.classAgreement).toBeNull();
    expect(c.classAgreementReason).toBe('Not computed: with same-class matching every matched pair has the same class, so class agreement is 100% by construction.');
    // The index counts cells, not matches: the same as class-blind.
    expect(c.index.agreement.bias.estimate).toBeCloseTo(100 * (2 / 3) - 50, 12);
  });

  it('same-class matching passes over a nearer cell of another class for a farther one of its own', () => {
    // Negative reference cell at 0, positive at 12 (6 µm apart); a positive product cell at 5:
    // 2.5 µm from the negative cell, 3.5 µm from the positive one, both inside 4 µm.
    const rn = ref(0, 'Negative');
    const rp = ref(12, 'Positive');
    const us = [slide('s1', 'p1', [rn, rp], [prod(5, 'Positive')])];
    const blind = run(us);
    expect(blind.confusion.counts[1]).toEqual([1, 0, 0]);
    expect(sens(blind)).toEqual(['0/1', '1/1', '0/0']);
    const same = run(us, { matching: 'same-class' });
    expect(same.confusion.counts[0]).toEqual([1, 0, 0]);
    expect(sens(same)).toEqual(['1/1', '0/1', '0/0']);
    expect(same.byClass[2]!.sensitivity.estimate).toBeNull();
    expect(same.byClass[2]!.sensitivity.reason).toBe('Not estimable: no excluded reference cells.');
    // The review queue's misses follow the plan's class rule too.
    expect(findingOutcomes(plan(), us)![0]!.slides[0]!.missed).toEqual([rp.id]);
    expect(findingOutcomes(plan({ ...CLASSES, matching: 'same-class' }), us)![0]!.slides[0]!.missed).toEqual([rn.id]);
  });

  it('excluded cells are left out of the index; a slide with no positive or negative reference cell has none and is counted', () => {
    const us = [
      // Reference 1 positive, 0 negative, 5 excluded: index 100%. Product: 1 positive, 1 negative, 3 excluded: 50%.
      slide('s1', 'p1', [ref(0, 'Positive'), ...[1, 2, 3, 4, 5].map((k) => ref(100 * k, 'Lymphocyte'))], [prod(2, 'Positive'), prod(102, 'Negative'), ...[2, 3, 4].map((k) => prod(100 * k + 2, 'Stroma'))]),
      // Reference: excluded cells only, so no index.
      slide('s2', 'p2', [ref(0, 'Stroma'), ref(100, 'Stroma')], [prod(2, 'Stroma')]),
      // Reference 1 of 4 positive (25%), product: excluded cells only, so no product index.
      slide('s3', 'p3', [ref(0, 'Positive'), ref(100, 'Negative'), ref(200, 'Negative'), ref(300, 'Negative')], [prod(2, 'Stroma')]),
      // Reference 3 of 4 (75%); no output from the product.
      slide('s4', 'p4', [ref(0, 'Positive'), ref(100, 'Positive'), ref(200, 'Positive'), ref(300, 'Negative')], null),
    ];
    const c = run(us);
    expect(c.index).toMatchObject({ noReferenceIndex: 1, noProductOutput: 1, noProductIndex: 1 });
    expect(c.index.agreement.n).toBe(1);
    expect(c.index.agreement.leftOut).toBe(3);
    expect(c.index.agreement.bias.estimate).toBe(-50);
    expect(c.index.agreement.reason).toBe('Not estimable: agreement on the continuous scale needs at least 2 slides with both indices.');
    // Intention-to-diagnose: the 4 reference cells of the failed slide are missed; leaving it out drops them.
    expect(sens(c)).toEqual(['2/5', '0/4', '5/7']);
    expect(sens(run(us, {}, 1))).toEqual(['2/2', '0/3', '5/7']);
  });

  it('a duplicate counts in the product index, not in PPV; a cell below the operating point counts nowhere', () => {
    const c = run([slide('s1', 'p1', [ref(0, 'Positive'), ref(100, 'Negative')], [prod(2, 'Positive'), prod(-3, 'Positive', 0.7), prod(102, 'Negative'), prod(500, 'Positive', 0.3)])]);
    expect(ppv(c)).toEqual(['1/1', '1/1', '0/0']);
    // Product cells for the index: 2 positive (one a duplicate) and 1 negative: 66.7%, against 50%.
    expect(c.index.agreement.bias.estimate).toBeCloseTo(100 * (2 / 3) - 50, 12);
  });

  it('refuses a cell with no class or with a value the plan does not list, naming the plan field and no cell', async () => {
    const us = [slide('s1', 'p1', [ref(0, 'Positive'), ref(100, undefined)], [prod(2, 'Positive')])];
    await expect(locked(plan(), us)).rejects.toThrow(ResultsInputError);
    await expect(locked(plan(), us)).rejects.toThrow('A reference cell has no class. The plan reads the class from properties.classification.name; give every point one.');
    const odd = [slide('s1', 'p1', [ref(0, 'Positive')], [prod(2, 'Mitosis')])];
    await expect(locked(plan(), odd)).rejects.toThrow('A product cell’s class is not one the plan lists for positive, negative or excluded cells (properties.classification.name). Amend the plan, or correct the file.');
  });

  it('a reference area to ignore absorbs a product cell under either matching, and is no cell', () => {
    const p = (m: CellClassPlan['matching']) => ({ ...plan({ ...CLASSES, matching: m }), matching: { ...plan().matching!, ignoreLabels: ['ignore'] } });
    const us = [slide('s1', 'p1', [ref(0, 'Positive'), ref(100, 'ignore')], [prod(2, 'Positive'), prod(101, 'Negative')])];
    for (const m of ['class-blind', 'same-class'] as const) {
      expect(validatePlan(p(m))).toEqual([]);
      const a = detectionResults(p(m), us)!.products[0]!.analyses[0]!;
      expect(a.totals.absorbed).toBe(1);
      expect(sens(a.classes!)).toEqual(['1/1', '0/0', '0/0']);
      expect(ppv(a.classes!)).toEqual(['1/1', '0/0', '0/0']);
    }
  });
});

// ---------------------------------------------------------------------------
// The made-up fixture against R
// ---------------------------------------------------------------------------

const RULES = ['intention-to-diagnose', 'exclude'] as const;
const CLS = ['pos', 'neg', 'exc'] as const;

describe('the made-up immunostain fixture against R (scripts/stats_refs_e5.R)', () => {
  for (const matching of ['class-blind', 'same-class'] as const) {
    it(`${matching}: per-class sensitivity, PPV and false positives per mm², the confusion table and class agreement, both failure rules`, async () => {
      const r = await locked(plan({ ...CLASSES, matching, primary: 'index-agreement' }));
      RULES.forEach((rule, i) => {
        const a = r.detection!.products[0]!.analyses[i]!;
        expect(a.failureRule).toBe(rule);
        const c = a.classes!;
        const want = REFS.analyses[matching][rule];
        expect(c.slides).toBe(want.slides);
        want.byClass.forEach((w, k) => {
          const got = c.byClass[k]!;
          expect(w.class).toBe(CLS[k]);
          for (const [g, x] of [
            [got.sensitivity, w.sensitivity],
            [got.ppv, w.ppv],
          ] as const) {
            expect([g.numerator, g.denominator]).toEqual([x.x, x.n]);
            expect(g.estimate!).toBeCloseTo(x.estimate!, 14);
            // Wilson's z is the app's normal quantile: about 1e-10 from R's qnorm.
            expect(g.wilson.low!).toBeCloseTo(x.low!, 9);
            expect(g.wilson.high!).toBeCloseTo(x.high!, 9);
          }
          const f = got.falsePositives;
          expect(f.numerator).toBe(w.falsePositives.k);
          expect(f.denominator).toBeCloseTo(w.falsePositives.area, 12);
          expect(f.estimate!).toBeCloseTo(w.falsePositives.estimate, 12);
          expect(f.perSlideMedian!).toBeCloseTo(w.falsePositives.median, 12);
          expect(f.poisson!.low!).toBeCloseTo(w.falsePositives.low, 10);
          expect(f.poisson!.high!).toBeCloseTo(w.falsePositives.high, 10);
          expect(f.unit).toBe(`false positives among ${['positive', 'negative', 'excluded'][k]} product cells per mm² of tissue`);
        });
        if (matching === 'class-blind') {
          expect(c.confusion.counts).toEqual(want.confusion);
          const g = c.classAgreement!;
          expect([g.numerator, g.denominator]).toEqual([want.classAgreement!.x, want.classAgreement!.n]);
          expect(g.wilson.low!).toBeCloseTo(want.classAgreement!.low!, 9);
          expect(g.wilson.high!).toBeCloseTo(want.classAgreement!.high!, 9);
        } else expect(c.classAgreement).toBeNull();
      });
    });
  }

  it('the index per slide and its agreement: Bland–Altman in percentage points, Lin’s CCC and ICC(A,1)', async () => {
    const c = await classes(plan());
    const w = REFS.index;
    const a = c.index.agreement;
    expect(a.n).toBe(w.slides.length);
    expect(a.leftOut).toBe(w.leftOut);
    expect(c.index.noProductOutput).toBe(1);
    expect(a.differenceUnit).toBe('percentage points');
    const L = w.limits;
    expect(a.bias.estimate!).toBeCloseTo(L.bias, 12);
    expect(a.sd!).toBeCloseTo(L.sd, 12);
    expect(a.bias.interval!.low!).toBeCloseTo(L.biasCi[0], 12);
    expect(a.bias.interval!.high!).toBeCloseTo(L.biasCi[1], 12);
    // The limits depend on the app's normal quantile, which agrees with R's qnorm to about 1e-9 (a limit, 1.96 SD away: 1e-8).
    expect(a.loaLow.estimate!).toBeCloseTo(L.loaLow, 7);
    expect(a.loaHigh.estimate!).toBeCloseTo(L.loaHigh, 7);
    expect(a.loaLow.interval!.low!).toBeCloseTo(L.loaLowCi[0], 7);
    expect(a.loaLow.interval!.high!).toBeCloseTo(L.loaLowCi[1], 7);
    expect(a.loaHigh.interval!.low!).toBeCloseTo(L.loaHighCi[0], 7);
    expect(a.loaHigh.interval!.high!).toBeCloseTo(L.loaHighCi[1], 7);
    expect(a.ccc.estimate!).toBeCloseTo(w.ccc.estimate, 12);
    expect(a.ccc.pearson!).toBeCloseTo(w.ccc.pearson, 12);
    expect(a.ccc.interval!.low!).toBeCloseTo(w.ccc.low, 8);
    expect(a.ccc.interval!.high!).toBeCloseTo(w.ccc.high, 8);
    expect(a.icc.estimate!).toBeCloseTo(w.icc.estimate, 12);
    expect(a.icc.interval!.low!).toBeCloseTo(w.icc.low, 8);
    expect(a.icc.interval!.high!).toBeCloseTo(w.icc.high, 8);
    // Every interval names its method; the bootstrap resampled the 5 patients of the 6 slides.
    expect([a.bias.interval!.method, a.loaLow.interval!.method, a.ccc.interval!.method, a.icc.interval!.method]).toEqual(['student-t', 'bland-altman-1999', 'fisher-z-lin', 'f-mcgraw-wong']);
    expect(a.bias.bootstrap).toMatchObject({ method: 'cluster-bootstrap', resampled: 'patient', clusters: 5, units: 6 });
  });

  it('every proportion has n, its patient bootstrap first and Wilson beside it, with what Wilson assumes', async () => {
    const c = await classes(plan());
    for (const m of [...c.byClass.flatMap((b) => [b.sensitivity, b.ppv]), c.classAgreement!]) {
      expect(m.primaryInterval).toBe('cluster-bootstrap');
      expect(m.bootstrap).toMatchObject({ resampled: 'patient', clusters: 5, units: 7, B: 500, seed: 20261228 });
      expect(m.wilson.note).toBe('Assumes independent cells; cells on one slide, and the slides of one patient, are not.');
    }
  });

  it('per slide instead of per mm² when the plan has no tissue source', async () => {
    const p = plan();
    const c = await classes({ ...p, detection: { ...p.detection!, tissue: { source: 'none', modelSha256: null, modelThreshold: null } } });
    const want = REFS.analyses['class-blind']['intention-to-diagnose'].byClass;
    c.byClass.forEach((b, k) => {
      expect(b.falsePositives.metric).toBe('false-positives-per-slide');
      expect(b.falsePositives.estimate!).toBeCloseTo(want[k]!.falsePositives.perSlide, 14);
      expect(b.falsePositives.poisson).toBeNull();
    });
  });

  it('is order-independent: shuffled slides and cells give the same digest', async () => {
    const shuffle = <T>(xs: readonly T[], seed: number): T[] => {
      const a = [...xs];
      let s = seed;
      for (let i = a.length - 1; i > 0; i--) {
        s = (s * 1103515245 + 12345) % 2147483648;
        const j = s % (i + 1);
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    };
    const mixed = shuffle(UNITS, 7).map((u, i) => ({
      ...u,
      reference: { ...u.reference, findings: shuffle(u.reference.findings!, i + 1) },
      ...(u.findings ? { findings: { A: shuffle(u.findings['A']!, i + 11) } } : {}),
    }));
    expect(await resultsDigest(await locked(plan(), mixed))).toBe(await resultsDigest(await locked(plan())));
  });

  it('a plan without cell classes gives the H1 results it gave before, with no classes key', async () => {
    const r = await locked(plan(null));
    for (const a of r.detection!.products[0]!.analyses) expect('classes' in a).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// With slide QC (#288 E7): the class results with and without the flagged slides
// ---------------------------------------------------------------------------

describe('cell classes with a slide-QC section (#288 E5 with E7)', () => {
  // The QC reference flags slide-02 (blur) and slide-06 (fold); a QC product flags slide-02 only.
  const FLAGGED = new Set(['slide-02', 'slide-06']);
  const qcUnits = UNITS.map((u) => ({
    ...u,
    slideQc: {
      reference: [{ tile: null, flags: u.unitId === 'slide-02' ? ['blur'] : u.unitId === 'slide-06' ? ['fold'] : [] }],
      products: { Q: [{ tile: null, flags: u.unitId === 'slide-02' ? ['blur'] : [] }] },
    },
  }));
  const qcPlan = (primary: 'all-slides' | 'without-flagged') => ({
    ...plan(),
    slideQc: {
      products: [{ id: 'Q', name: 'QC tool', version: '1' }],
      flagClasses: ['blur', 'fold'],
      unit: 'slide' as const,
      tileSizePx: null,
      reference: { description: 'One pathologist, made-up' },
      mainEndpoint: { primary },
    },
  });

  it('each view carries the class results of its own slides: every slide, and the slides the QC reference does not flag', async () => {
    const p = qcPlan('without-flagged');
    expect(validatePlan(p)).toEqual([]);
    const r = await locked(p, qcUnits);
    const [all, kept] = r.slideQc!.mainEndpoint.views;
    expect([all!.view, all!.primary, kept!.view, kept!.primary]).toEqual(['all-slides', false, 'without-flagged', true]);
    // Every slide: the main results' own classes, to the byte.
    expect(JSON.stringify(all!.cellClasses)).toBe(JSON.stringify([{ productId: 'A', name: 'Product A', version: '1', classes: r.detection!.products[0]!.analyses[0]!.classes }]));
    // Without the flagged slides: the same engine on the 5 other slides.
    const direct = detectionResults(p, qcUnits.filter((u) => !FLAGGED.has(u.unitId)))!.products[0]!.analyses[0]!.classes!;
    expect(JSON.stringify(kept!.cellClasses![0]!.classes)).toBe(JSON.stringify(direct));
    expect(kept!.cellClasses![0]!.classes.slides).toBe(5);
    expect(kept!.cellClasses![0]!.classes.index.agreement.n).toBe(4);
  });

  it('the page gives the primary part by cell class in both views, with its n', async () => {
    const p = qcPlan('all-slides');
    const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e5_qc' }), DATA, ctx);
    const opened = await openResults(s, ctx);
    const page = pageVersion(computeStudyResults(opened.study, qcUnits, ctx), p, resultsView(opened.study).order[0]!, 1);
    const views = page.slideQc!.main.views;
    expect(views.map((v) => v.cellClasses!.map((c) => c.heading))).toEqual([
      ['By cell class, agreement of the index (the plan’s primary part), Product A 1'],
      ['By cell class, agreement of the index (the plan’s primary part), Product A 1'],
    ]);
    expect(views[0]!.cellClasses![0]!.measures.map((m) => m.id)).toEqual(['bias', 'loa-low', 'loa-high', 'ccc', 'icc'].map((k) => `qc:main:all-slides:cells:A:index:${k}`));
    expect(views[0]!.cellClasses![0]!.measures[0]!.shown.n).toBe('6 slides with both indices, from 5 patients');
    expect(views[1]!.cellClasses![0]!.measures[0]!.shown.n).toBe('4 slides with both indices, from 4 patients');
    // The main "By cell class" block stays the one on every slide.
    expect(page.cellClasses![0]!.sections[0]!.analyses[0]!.measures[0]!.shown.n).toBe('6 slides with both indices, from 5 patients');
  });

  it('without cell classes a slide-QC view has no class key', async () => {
    const p = { ...qcPlan('all-slides'), detection: { ...plan(null).detection! } };
    const r = await locked(p, qcUnits);
    for (const v of r.slideQc!.mainEndpoint.views) expect('cellClasses' in v).toBe(false);
  });
});
