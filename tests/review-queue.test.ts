/**
 * The review queue of a locked-plan study (#258 slice Q1).
 *
 * On the e2e fixtures the results page is pinned on (tests/results-page.test.ts):
 * D1's 24 pseudonymous CT exams (e2e/fixtures/study-import) and D2's nine
 * slides (tests/fixtures/pathology-eval), and on H1's made-up point table
 * (tests/fixtures/detection-metrics/units.json) for finding-level items.
 *
 * The rule (slice table, Q1): the queue holds every false negative and false
 * positive the locked result counts, exactly, plus the fixed control sample;
 * its order is a declared rule, never the score; and reviewing never changes
 * a locked number.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { canonicalV2 } from '../src/lib/plan/canonical';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { importFingerprint, planProductsFromImport } from '../src/lib/plan/from-import';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import {
  createStudy,
  lockStudy,
  lockedAnalysis,
  NotLockedError,
  openResults,
  recordReferenceVersion,
  recordReviewDecision,
  StudyStateError,
  verifyStudy,
  type LockedAnalysis,
  type Study,
  type StudyContext,
} from '../src/lib/plan/study';
import { correctedUnits, referenceVersionFile, referenceVersions, referenceVersionSha256 } from '../src/lib/study/reference-versions';
import { computeResults, resultsDigest } from '../src/lib/results/engine';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';
import { joinStudy, parseCases, parseOutput, parseReference, studyDataFiles } from '../src/lib/study/import';
import {
  afterReview,
  buildReviewQueue,
  categoriesFor,
  CONTROL_FRACTION,
  dispositions,
  queueRule,
  reviewCorrections,
  type ReviewItem,
  type ReviewQueue,
} from '../src/lib/study/review-queue';

const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const ctx: StudyContext = { actor: 'Dr R', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const D1 = 'e2e/fixtures/study-import';
const D2 = 'tests/fixtures/pathology-eval';

/** D1 as the results e2e test plans it: both products at 0.5, intention-to-diagnose first. */
async function radiology(over: Partial<AnalysisPlan> = {}) {
  const read = (f: string) => new Uint8Array(readFileSync(`${D1}/${f}`));
  const cases = await parseCases('cases.csv', read('cases.csv'), SALT);
  const reference = await parseReference('reference.tsv', read('reference.tsv'), SALT);
  const a = await parseOutput('product-a.csv', read('product-a.csv'), SALT, { name: 'Product A', version: '' });
  const b = await parseOutput('product-b.xlsx', read('product-b.xlsx'), SALT, { name: 'Product B', version: '' });
  const input = { cases, reference, products: [{ output: a }, { output: b }] };
  const joined = joinStudy(input);
  const products = planProductsFromImport([], joined.report.products).map((p) => ({ ...p, version: p.version || '1.0' }));
  const base = draftPlan({
    title: 'Head CT triage, local check',
    domain: 'radiology',
    intendedUse: 'Flag non-contrast head CT with suspected haemorrhage for priority reading.',
    population: { description: 'Adults seen in the emergency department', sites: ['site-a'] },
    products,
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...base,
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
    ],
    ...over,
  };
  const study = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_q1_radiology' }), importFingerprint(studyDataFiles(input), plan.products), ctx);
  const opened = await openResults(study, ctx);
  return { study: opened.study, analysis: opened.analysis, units: joined.units };
}

/** D2's nine slides combined into patients, as the results e2e test's locked study. */
async function pathology(aggregation: AnalysisPlan['aggregation']) {
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${D2}/${f}`)) });
  const base = draftPlan({
    title: 'Colon biopsy triage, made-up cohort',
    domain: 'pathology',
    intendedUse: 'Flag H&E colon slides with suspected adenocarcinoma for priority review.',
    population: { description: 'Made-up slides', sites: ['site-1', 'site-2'] },
    products: [
      { id: 'A', name: 'Product A', version: '1.0' },
      { id: 'B', name: 'Product B', version: '2.0' },
    ],
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...base,
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
    ],
    aggregation,
  };
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, plan.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A'), await parseSlideScores(pick('product-b.tsv'), SALT, 'B')],
    },
    plan,
  );
  const locked = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_q1_pathology' }), s.fingerprint!, ctx);
  const opened = await openResults(locked, ctx);
  return { study: opened.study, analysis: opened.analysis, units: s.units, slides: s.slides };
}

const discordant = (q: ReviewQueue) => q.items.filter((i) => i.kind !== 'control');
const of = (q: ReviewQueue, productIndex: number, kind: 'miss' | 'false-alarm') => q.items.filter((i) => i.productIndex === productIndex && i.kind === kind && i.level === 'unit');

describe('queue built from a locked result', () => {
  it('radiology: every false negative and false positive of the primary table, per product, exactly', async () => {
    const { analysis, units } = await radiology();
    const results = computeResults(analysis, units);
    const q = await buildReviewQueue(analysis, units);
    expect(q.unit).toBe('exam');
    expect(q.domain).toBe('radiology');
    let errors = 0;
    for (const [i, p] of results.products.entries()) {
      const t = p.analyses[0]!.table!;
      expect(p.analyses[0]!.role).toBe('primary');
      expect(of(q, i + 1, 'miss')).toHaveLength(t.fn);
      expect(of(q, i + 1, 'false-alarm')).toHaveLength(t.fp);
      expect(q.counts.products[i]).toMatchObject({ productIndex: i + 1, misses: t.fn, falseAlarms: t.fp, findingMisses: null });
      errors += t.fn + t.fp;
      // Each unit with no output is counted against the product (intention-to-diagnose) and marked so.
      expect(of(q, i + 1, 'miss').filter((x) => x.noOutput)).toHaveLength(t.failedPositive);
      expect(of(q, i + 1, 'false-alarm').filter((x) => x.noOutput)).toHaveLength(t.failedNegative);
    }
    expect(discordant(q)).toHaveLength(errors);
    // Hand count (tests/results-page.test.ts): Product A misses 1 and flags 1 wrongly, both exams with no output.
    expect(q.counts.products[0]).toMatchObject({ misses: 1, falseAlarms: 1 });
    expect(new Set(q.items.map((i) => i.id)).size).toBe(q.items.length);
  });

  it('a plan that leaves failures out: the queue follows its primary table, without the units that have no output', async () => {
    const base = await radiology();
    const fh = base.analysis.plan.failureHandling;
    const { analysis, units } = await radiology({ failureHandling: { primary: 'exclude', sensitivityAnalysis: 'none', missingReference: fh.missingReference } });
    const results = computeResults(analysis, units);
    const q = await buildReviewQueue(analysis, units);
    for (const [i, p] of results.products.entries()) {
      expect(p.analyses[0]!.failureRule).toBe('exclude');
      expect(of(q, i + 1, 'miss')).toHaveLength(p.analyses[0]!.table!.fn);
      expect(of(q, i + 1, 'false-alarm')).toHaveLength(p.analyses[0]!.table!.fp);
    }
    expect(q.items.some((i) => i.noOutput)).toBe(false);
  });

  it('pathology combined into patients: one item per patient, with its slides', async () => {
    const { analysis, units, slides } = await pathology({ to: 'patient', rule: 'max' });
    const results = computeResults(analysis, units, { slides });
    const q = await buildReviewQueue(analysis, units, { slides });
    expect(q.unit).toBe('patient');
    for (const [i, p] of results.products.entries()) {
      const t = p.analyses[0]!.table!;
      expect(of(q, i + 1, 'miss').length + of(q, i + 1, 'false-alarm').length).toBe(t.fn + t.fp);
    }
    for (const i of q.items) expect(i.slideIds!.length).toBeGreaterThan(0);
  });

  it('pathology per slide: counts equal the slide tables', async () => {
    const { analysis, units } = await pathology(null);
    const results = computeResults(analysis, units);
    const q = await buildReviewQueue(analysis, units);
    expect(q.unit).toBe('slide');
    const total = results.products.reduce((n, p) => n + p.analyses[0]!.table!.fn + p.analyses[0]!.table!.fp, 0);
    expect(discordant(q)).toHaveLength(total);
    // Hand count from the fixture files: A misses SL-0006 (0.33); B has no output for SL-0006 (a miss) and misses nothing else.
    expect(q.counts.products.map((p) => [p.misses, p.falseAlarms])).toEqual([
      [1, 0],
      [1, 0],
    ]);
  });

  it('controls: a fixed share of the concordant units, chosen by the lock hash, the same on every build of the queue', async () => {
    const { analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    expect(q.counts.controls).toBe(Math.ceil(CONTROL_FRACTION * q.counts.concordant));
    expect(q.items.filter((i) => i.kind === 'control')).toHaveLength(q.counts.controls);
    expect(q.counts.controls).toBeGreaterThan(0);
    // Concordant: every product called it right. No control is an error of any product.
    const errorUnits = new Set(discordant(q).map((i) => i.unitId));
    for (const c of q.items.filter((i) => i.kind === 'control')) {
      expect(errorUnits.has(c.unitId)).toBe(false);
      expect(c.productId).toBeNull();
      expect(c.score).toBeNull();
    }
    // Rows in another order give the same queue, item for item.
    const again = await buildReviewQueue(analysis, [...units].reverse());
    expect(again.items.map((i) => i.id)).toEqual(q.items.map((i) => i.id));
  });
});

describe('order: a declared rule, never the score', () => {
  it('random is fixed by the lock hash; by-unit sorts by exam', async () => {
    const { analysis, units } = await radiology();
    const r = await buildReviewQueue(analysis, units, { order: 'random' });
    const u = await buildReviewQueue(analysis, units, { order: 'by-unit' });
    expect(new Set(r.items.map((i) => i.id))).toEqual(new Set(u.items.map((i) => i.id)));
    const ids = u.items.map((i) => i.unitId);
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(queueRule(r)).toContain('Order: random, fixed by the lock hash. Not by score.');
    expect(queueRule(u)).toContain('Order: by exam. Not by score.');
  });

  it('the random order does not follow the score', async () => {
    const { analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    const scores = q.items.filter((i) => i.score !== null).map((i) => i.score!);
    const asc = [...scores].sort((a, b) => a - b);
    const desc = [...asc].reverse();
    expect(scores.length).toBeGreaterThan(2);
    expect(scores).not.toEqual(asc);
    expect(scores).not.toEqual(desc);
  });
});

describe('finding-level items (pathology detection metrics)', () => {
  const UNITS = JSON.parse(readFileSync('tests/fixtures/detection-metrics/units.json', 'utf8')) as EvalUnit[];
  const h = (c: string) => c.repeat(64);
  const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
  const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

  function plan(): AnalysisPlan {
    const p = draftPlan({
      title: 'Mitosis detection, 2026 cohort',
      domain: 'pathology',
      intendedUse: 'Mark mitotic figures on H&E slides for the pathologist to review.',
      population: { description: 'Consecutive resections', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1' }],
      productUnderTest: 'A',
    });
    return {
      ...p,
      thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
      matching: {
        criterion: 'centre-distance',
        threshold: 10,
        unit: 'um',
        assignment: 'greedy-score',
        tieBreak: 'score-desc-then-iou-desc-then-id',
        duplicates: 'ignore',
        mpp: { x: 0.5, y: 0.25, source: 'file' },
        ignoreLabels: ['uncertain'],
        region: 'whole-image',
        unitFromFindings: null,
      },
      detection: { tissue: { source: 'none', modelSha256: null, modelThreshold: null }, areaMm2: 1, froc: null, counts: null },
      bootstrap: { resamples: 200, seed: 7, cluster: 'patient' },
    };
  }

  it('every reference object missed and every unmatched product finding, as the detection totals count them', async () => {
    const s = await lockStudy(await createStudy(plan(), { ...ctx, id: 'study_q1_h1' }), DATA, ctx);
    const { analysis } = await openResults(s, ctx);
    const totals = computeResults(analysis, UNITS).detection!.products[0]!.analyses[0]!.totals;
    const q = await buildReviewQueue(analysis, UNITS);
    const f = (kind: string) => q.items.filter((i) => i.level === 'finding' && i.kind === kind);
    expect(f('miss')).toHaveLength(totals.fn);
    expect(f('false-alarm')).toHaveLength(totals.fp);
    expect(q.counts.products[0]).toMatchObject({ findingMisses: totals.fn, findingFalseAlarms: totals.fp });
    expect(totals.fn + totals.fp).toBeGreaterThan(0);
    for (const i of f('miss')) expect(UNITS.find((u) => u.unitId === i.unitId)!.reference.findings!.some((x) => x.id === i.findingId)).toBe(true);
    for (const i of f('false-alarm')) expect(UNITS.find((u) => u.unitId === i.unitId)!.findings!.A!.some((x) => x.id === i.findingId)).toBe(true);
    expect(queueRule(q)[1]).toMatch(/^Every reference object no finding matched/);
  });
});

describe('review is not evaluation', () => {
  it('dispositions are review.decided records of the lock; the locked versions and every result number stay byte-identical', async () => {
    const { study, analysis, units } = await radiology();
    const before = await resultsDigest(computeResults(analysis, units));
    const versionsBefore = canonicalV2(study.versions);
    const q = await buildReviewQueue(analysis, units);
    let s: Study = study;
    for (const [n, item] of q.items.entries()) {
      const cats = categoriesFor(q.domain, item);
      s = await recordReviewDecision(s, { itemId: item.id, version: q.version, decision: 'first-look', category: 'finding' }, { ...ctx, now: `2026-12-28T11:00:${String(n).padStart(2, '0')}.000Z` });
      s = await recordReviewDecision(s, { itemId: item.id, version: q.version, decision: 'category', category: cats[n % cats.length]!.key }, ctx);
    }
    // Everything the reviewer did is in the audit chain, which still verifies.
    expect(s.audit.filter((r) => r.kind === 'review.decided')).toHaveLength(2 * q.items.length);
    expect((await verifyStudy(s)).ok).toBe(true);
    // The locked versions are the same bytes, and the results computed again from them are the same digest.
    expect(canonicalV2(s.versions)).toBe(versionsBefore);
    const again = lockedAnalysis(s, { version: q.version, appVersion: ctx.appVersion, statsVersion: ctx.statsVersion });
    expect(await resultsDigest(computeResults(again, units))).toBe(before);
    // So is the queue.
    expect((await buildReviewQueue(again, units)).items).toEqual(q.items);

    const done = dispositions(s, q.lockSha256);
    expect(done.size).toBe(q.items.length);
    for (const i of q.items) expect(done.get(i.id)).toMatchObject({ firstLook: 'finding', actor: 'Dr R' });
  });

  it('the latest decision wins; another version’s decisions are not read', async () => {
    const { study, analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    const item = q.items.find((i) => i.kind === 'miss')!;
    let s = await recordReviewDecision(study, { itemId: item.id, version: 1, decision: 'category', category: 'subtle' }, ctx);
    s = await recordReviewDecision(s, { itemId: item.id, version: 1, decision: 'category', category: 'reference-wrong' }, ctx);
    expect(dispositions(s, q.lockSha256).get(item.id)!.category).toBe('reference-wrong');
    expect(dispositions(s, 'f'.repeat(64)).size).toBe(0);
  });

  it('after review: counts by product, kind and category, and references called wrong in each direction; no number recomputed', async () => {
    const { study, analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    const miss = q.items.find((i) => i.kind === 'miss' && i.productIndex === 1)!;
    const fa = q.items.find((i) => i.kind === 'false-alarm' && i.productIndex === 1)!;
    const control = q.items.find((i) => i.kind === 'control')!;
    let s = await recordReviewDecision(study, { itemId: miss.id, version: 1, decision: 'category', category: 'reference-wrong' }, ctx);
    s = await recordReviewDecision(s, { itemId: fa.id, version: 1, decision: 'category', category: 'reference-missed' }, ctx);
    s = await recordReviewDecision(s, { itemId: control.id, version: 1, decision: 'category', category: 'reference-correct' }, ctx);
    // A first look alone is not a review.
    s = await recordReviewDecision(s, { itemId: q.items.find((i) => ![miss, fa, control].includes(i))!.id, version: 1, decision: 'first-look', category: 'no-finding' }, ctx);
    const a = afterReview(q, dispositions(s, q.lockSha256));
    expect(a.reviewed).toBe(3);
    expect(a.items).toBe(q.items.length);
    expect(a.referenceWrong).toEqual({ positiveToNegative: 1, negativeToPositive: 1 });
    const row = (kind: string, p: number | null) => a.rows.find((r) => r.kind === kind && r.productIndex === p)!;
    expect(row('miss', 1)).toMatchObject({ items: of(q, 1, 'miss').length, reviewed: 1, byCategory: [{ key: 'reference-wrong', count: 1 }] });
    expect(row('false-alarm', 1).byCategory).toEqual([{ key: 'reference-missed', label: 'Real finding missed by the reference', count: 1 }]);
    expect(row('control', null)).toMatchObject({ reviewed: 1 });
    expect(JSON.stringify(a)).not.toMatch(/sensitivity|specificity/i);
  });
});

describe('names, gate and wording', () => {
  it('names products by their place only, never by their names', async () => {
    const { analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    const text = JSON.stringify(q);
    for (const p of analysis.plan.products) expect(text).not.toContain(p.name);
    expect(q.items.filter((i) => i.productIndex !== null).every((i) => i.productIndex === 1 || i.productIndex === 2)).toBe(true);
  });

  it('refuses an analysis that did not come through the gate', async () => {
    const { analysis, units } = await radiology();
    const forged = { ...analysis } as LockedAnalysis;
    await expect(buildReviewQueue(forged, units)).rejects.toBeInstanceOf(NotLockedError);
  });

  it('categories follow the medical reviews, one set per domain and kind; no banned word', () => {
    const keys = (d: 'radiology' | 'pathology', kind: 'miss' | 'false-alarm') => categoriesFor(d, { kind, positive: kind === 'miss' }).map((c) => c.key);
    expect(keys('radiology', 'miss')).toEqual(['clear-miss', 'subtle', 'outside-intended-use', 'image-quality', 'mislocated', 'reference-wrong', 'second-opinion']);
    expect(keys('radiology', 'false-alarm')).toEqual(['true-false-alarm', 'reference-missed', 'mimic', 'stable-known', 'device-artefact', 'second-opinion']);
    expect(keys('pathology', 'miss')).toEqual(['true-miss', 'reference-wrong', 'too-small', 'outside-area', 'artefact-obscures', 'second-opinion']);
    expect(keys('pathology', 'false-alarm')).toEqual(['true-false-alarm', 'reference-missed', 'mimic', 'artefact', 'out-of-focus', 'stain-issue', 'tissue-edge', 'second-opinion']);
    const all = (['radiology', 'pathology'] as const).flatMap((d) => (['miss', 'false-alarm', 'control'] as const).flatMap((k) => categoriesFor(d, { kind: k, positive: true }).map((c) => c.label)));
    for (const w of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(all.join(' ').toLowerCase()).not.toContain(w);
  });
});

describe('a correction in review makes a new reference version (#287 PV8)', () => {
  async function reviewed() {
    const { study, analysis, units } = await radiology();
    const q = await buildReviewQueue(analysis, units);
    const miss = q.items.find((i) => i.kind === 'miss' && i.productIndex === 1)!;
    const fa = q.items.find((i) => i.kind === 'false-alarm' && i.productIndex === 1)!;
    const control = q.items.find((i) => i.kind === 'control')!;
    let s = await recordReviewDecision(study, { itemId: miss.id, version: 1, decision: 'category', category: 'reference-wrong' }, ctx);
    s = await recordReviewDecision(s, { itemId: fa.id, version: 1, decision: 'category', category: 'reference-missed' }, ctx);
    s = await recordReviewDecision(s, { itemId: control.id, version: 1, decision: 'category', category: 'reference-correct' }, ctx);
    return { study, s, analysis, units, q, miss, fa };
  }

  it('saves version 2 in the audit chain; the locked versions, the units and every result stay byte-identical', async () => {
    const { study, s, analysis, units, q, miss, fa } = await reviewed();
    const before = await resultsDigest(computeResults(analysis, units));
    const versionsBefore = canonicalV2(study.versions);
    const unitsBefore = canonicalV2(units);
    const { corrections, conflicts } = reviewCorrections(q, dispositions(s, q.lockSha256));
    expect(conflicts).toBe(0);
    expect(corrections).toEqual([
      { target: 'unit', unitId: expect.any(String), findingId: null, productId: null, change: expect.any(String), itemIds: [expect.any(String)] },
      { target: 'unit', unitId: expect.any(String), findingId: null, productId: null, change: expect.any(String), itemIds: [expect.any(String)] },
    ]);
    expect(corrections.find((c) => c.unitId === miss.unitId)).toMatchObject({ change: 'positive-to-negative', itemIds: [miss.id] });
    expect(corrections.find((c) => c.unitId === fa.unitId)).toMatchObject({ change: 'negative-to-positive', itemIds: [fa.id] });

    const s2 = await recordReferenceVersion(s, { version: 1, corrections }, { ...ctx, now: '2026-12-28T12:00:00.000Z' });
    const rec = s2.audit[s2.audit.length - 1]!;
    expect(rec).toMatchObject({ kind: 'reference.versioned', actor: 'Dr R', data: { studyId: s.id, lockSha256: q.lockSha256, number: 2, parentSha256: q.lockSha256 } });
    expect(rec.data.sha256).toBe(await referenceVersionSha256({ lockSha256: q.lockSha256, number: 2, parentSha256: q.lockSha256, corrections }));
    expect((await verifyStudy(s2)).ok).toBe(true);
    const versions = referenceVersions(s2, q.lockSha256);
    expect(versions.map((v) => [v.number, v.corrections.length])).toEqual([
      [1, 0],
      [2, 2],
    ]);

    // Nothing locked moved: the versions are the same bytes, so are the units, and the results the same digest.
    expect(canonicalV2(s2.versions)).toBe(versionsBefore);
    const again = lockedAnalysis(s2, { version: 1, appVersion: ctx.appVersion, statsVersion: ctx.statsVersion });
    expect(await resultsDigest(computeResults(again, units))).toBe(before);
    // The corrected reference is a copy.
    const fixed = correctedUnits(units, versions[1]!.corrections);
    expect(canonicalV2(units)).toBe(unitsBefore);
    expect(fixed.find((u) => u.unitId === miss.unitId)!.reference.positive).toBe(false);
    expect(fixed.find((u) => u.unitId === fa.unitId)!.reference.positive).toBe(true);
    expect(fixed.filter((u, k) => u !== units[k]).length).toBe(2);
    // The file names units by pseudonym only, and no product by name.
    const file = JSON.stringify(referenceVersionFile(s2.id, versions[1]!, units));
    expect(file).not.toMatch(/Product A|Product B|reference\.tsv|product-a/);
  });

  it('refuses to save the same corrections twice; a changed decision makes version 3, linked to version 2', async () => {
    const { s, q, miss, fa } = await reviewed();
    const first = reviewCorrections(q, dispositions(s, q.lockSha256)).corrections;
    const s2 = await recordReferenceVersion(s, { version: 1, corrections: first }, ctx);
    await expect(recordReferenceVersion(s2, { version: 1, corrections: first }, ctx)).rejects.toThrow(StudyStateError);
    // No correction at all is not a version either.
    await expect(recordReferenceVersion(s, { version: 1, corrections: [] }, ctx)).rejects.toThrow(/nothing new/);
    const s3a = await recordReviewDecision(s2, { itemId: miss.id, version: 1, decision: 'category', category: 'clear-miss' }, ctx);
    const now = reviewCorrections(q, dispositions(s3a, q.lockSha256)).corrections;
    expect(now.map((c) => c.unitId)).toEqual([fa.unitId]);
    const s3 = await recordReferenceVersion(s3a, { version: 1, corrections: now }, ctx);
    const [, v2, v3] = referenceVersions(s3, q.lockSha256);
    expect(v3).toMatchObject({ number: 3, parentSha256: v2!.sha256 });
    expect(v3!.corrections).toHaveLength(1);
    expect((await verifyStudy(s3)).ok).toBe(true);
  });

  it('verification catches a reference version whose corrections were changed afterwards', async () => {
    const { s, q } = await reviewed();
    const s2 = await recordReferenceVersion(s, { version: 1, corrections: reviewCorrections(q, dispositions(s, q.lockSha256)).corrections }, ctx);
    const forged: Study = structuredClone(s2);
    const rec = forged.audit[forged.audit.length - 1]!;
    const c = (rec.data.corrections as { change: string }[])[0]!;
    c.change = c.change === 'positive-to-negative' ? 'negative-to-positive' : 'positive-to-negative';
    const v = await verifyStudy(forged);
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ where: 'reference version 2', message: 'Its corrections do not match its recorded hash.' });
  });

  it('items that disagree about one unit are a conflict and are left out', () => {
    const item = (id: string, kind: ReviewItem['kind'], productIndex: number): ReviewItem => ({
      id,
      kind,
      level: 'unit',
      unitId: 'exam-7',
      clusterId: 'p-7',
      slideIds: null,
      positive: true,
      productId: `P${productIndex}`,
      productIndex,
      score: 0.1,
      threshold: 0.5,
      noOutput: false,
      findingId: null,
    });
    const q = { domain: 'radiology', items: [item('a', 'miss', 1), item('b', 'miss', 2)] } as unknown as ReviewQueue;
    const d = (category: string) => ({ firstLook: null, category, actor: 'Dr R', at: ctx.now! });
    expect(reviewCorrections(q, new Map([['a', d('reference-wrong')], ['b', d('reference-wrong')]]))).toMatchObject({ conflicts: 0, corrections: [{ itemIds: ['a', 'b'] }] });
    expect(reviewCorrections(q, new Map([['a', d('reference-wrong')], ['b', d('clear-miss')]]))).toEqual({ conflicts: 1, corrections: [] });
  });

  it('on a slide: a missed reference object is removed, a real false alarm is added to the reference', async () => {
    const UNITS = JSON.parse(readFileSync('tests/fixtures/detection-metrics/units.json', 'utf8')) as EvalUnit[];
    const p = draftPlan({
      title: 'Mitosis detection, 2026 cohort',
      domain: 'pathology',
      intendedUse: 'Mark mitotic figures on H&E slides for the pathologist to review.',
      population: { description: 'Consecutive resections', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1' }],
      productUnderTest: 'A',
    });
    const h = (c: string) => c.repeat(64);
    const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
    const plan: AnalysisPlan = {
      ...p,
      thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
      matching: {
        criterion: 'centre-distance',
        threshold: 10,
        unit: 'um',
        assignment: 'greedy-score',
        tieBreak: 'score-desc-then-iou-desc-then-id',
        duplicates: 'ignore',
        mpp: { x: 0.5, y: 0.25, source: 'file' },
        ignoreLabels: ['uncertain'],
        region: 'whole-image',
        unitFromFindings: null,
      },
      detection: { tissue: { source: 'none', modelSha256: null, modelThreshold: null }, areaMm2: 1, froc: null, counts: null },
      bootstrap: { resamples: 200, seed: 7, cluster: 'patient' },
    };
    const st = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_pv8_h1' }), buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]), ctx);
    const { study, analysis } = await openResults(st, ctx);
    const q = await buildReviewQueue(analysis, UNITS);
    const miss = q.items.find((i) => i.level === 'finding' && i.kind === 'miss')!;
    const fa = q.items.find((i) => i.level === 'finding' && i.kind === 'false-alarm')!;
    let s = await recordReviewDecision(study, { itemId: miss.id, version: 1, decision: 'category', category: 'reference-wrong' }, ctx);
    s = await recordReviewDecision(s, { itemId: fa.id, version: 1, decision: 'category', category: 'reference-missed' }, ctx);
    const { corrections } = reviewCorrections(q, dispositions(s, q.lockSha256));
    expect(corrections).toContainEqual({ target: 'finding', unitId: miss.unitId, findingId: miss.findingId, productId: null, change: 'positive-to-negative', itemIds: [miss.id] });
    expect(corrections).toContainEqual({ target: 'finding', unitId: fa.unitId, findingId: fa.findingId, productId: 'A', change: 'negative-to-positive', itemIds: [fa.id] });
    s = await recordReferenceVersion(s, { version: 1, corrections }, ctx);
    expect((await verifyStudy(s)).ok).toBe(true);
    const fixed = correctedUnits(UNITS, referenceVersions(s, q.lockSha256)[1]!.corrections);
    const refIds = (us: EvalUnit[], id: string) => us.find((u) => u.unitId === id)!.reference.findings!.map((f) => f.id);
    expect(refIds(UNITS, miss.unitId)).toContain(miss.findingId);
    expect(refIds(fixed, miss.unitId)).not.toContain(miss.findingId);
    expect(refIds(UNITS, fa.unitId)).not.toContain(fa.findingId);
    expect(refIds(fixed, fa.unitId)).toContain(fa.findingId);
  });
});
