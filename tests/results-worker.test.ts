/**
 * S3 follow-up: the results engine runs in the results worker
 * (src/workers/results.worker.ts), off the page. What the worker computes
 * must be the in-page engine's results to the byte: same plan, same data,
 * same seed, same digest. Both sides are run here and their JSON digests
 * compared, through a structured clone each way as postMessage makes, on
 *
 * - the results engine's own fixture (tests/fixtures/results-engine), whose
 *   digest must still be the PINNED_DIGEST of tests/results-engine.test.ts;
 * - D2's slides combined into patients (the pathology e2e study);
 * - a study amended after its results were opened (two versions, one
 *   primary, one with no verdict);
 * - a scored Ki-67 study on a continuous scale (#288 E2): agreement at the
 *   cut-offs and on the continuous scale (tests/fixtures/pathology-ki67);
 * - a HER2 study on an ordinal scale (#288 E3): the cut-offs, the confusion
 *   table and kappa (tests/fixtures/pathology-her2);
 * - a Ki-67 study with a locked scoring region and scored positions (#288 E6):
 *   the region check (tests/fixtures/pathology-ki67-region);
 * - a Ki-67 study with three readers (#288 E4): readers against the product
 *   (tests/fixtures/pathology-ki67-readers);
 * - the site case-mix standardisation (#258 S5) on its Simpson fixture
 *   (tests/fixtures/casemix);
 * - PPV and NPV at the plan's declared prevalences (#288 E10), yes/no and
 *   scored;
 * - a slide-QC product's tile flags against the QC reference, and the main
 *   endpoint with and without the flagged slides (#288 E7), on the blur test
 *   of the example slide (tests/fixtures/pathology-qc).
 * - an immunostain cell study with cell classes (#288 E5): per-class
 *   detection, the class confusion and the index agreement, from its slide
 *   import with cell points (tests/fixtures/pathology-ki67-cells).
 *
 * Also: the progress hook leaves every number as it is; what crosses to the
 * worker carries no file name and no profile name; the runner's cancel,
 * error and no-worker paths.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCellPoints } from '../src/lib/pathology/eval/cell-points';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { parseScoredPositions, parseScoringRegion } from '../src/lib/pathology/eval/scored-positions';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { parseQcFlags } from '../src/lib/pathology/eval/slide-qc';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { amendStudy, createStudy, lockedAnalysis, lockStudy, openResults, type Study, type StudyContext } from '../src/lib/plan/study';
import { computeResults, computeStudyResults, resultsDigest } from '../src/lib/results/engine';
import { jobErrorMessage, resultsJob, runResultsJob, type ComputedVersion, type ResultsJob, type ResultsMessage, type ResultsProgress } from '../src/lib/results/results-job';
import { ResultsCancelled, runResults } from '../src/lib/results/results-runner';
import { withBootstrapProgress } from '../src/lib/stats/cluster-bootstrap';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'results-engine');
const UNITS = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as { alpha: number; seed: number; resamples: number };
/** The engine's pin, read from its test so the two can never drift apart. */
const PINNED_DIGEST = /const PINNED_DIGEST = '([0-9a-f]{64})'/.exec(readFileSync(join(__dirname, 'results-engine.test.ts'), 'utf8'))![1]!;

// The engine test's plan, data and context, so the digest is its pinned one.
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: c.repeat(64),
  contentSha256: c.repeat(64),
});
const DATA = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('output', 'd', 'B')]);

function plan(): AnalysisPlan {
  const p = draftPlan({
    title: 'Chest X-ray triage, 2026 cohort',
    domain: 'radiology',
    intendedUse: 'Flag adult chest radiographs with a suspected nodule for priority reading.',
    population: { description: 'Adults, consecutive outpatient exams', sites: ['site-1', 'site-2'] },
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
  };
}

const lockedStudy = async (p = plan()) => lockStudy(await createStudy(p, { ...ctx, id: 'study_1' }), DATA, ctx);

type Rows = { units: EvalUnit[]; slides: Parameters<typeof resultsJob>[1]['slides'] };

/** What the results page did before the worker: open each version, run the engine in the page, digest. */
async function inPage(study: Study, rows: Rows, versions: number[]): Promise<{ study: Study; digests: string[]; json: string[] }> {
  let s = study;
  const digests: string[] = [];
  const json: string[] = [];
  for (const version of versions) {
    const opened = await openResults(s, { ...ctx, version });
    s = opened.study;
    const r = computeResults(opened.analysis, rows.units, { slides: rows.slides ?? undefined });
    digests.push(await resultsDigest(r));
    json.push(JSON.stringify(r));
  }
  return { study: s, digests, json };
}

/** The same through the worker's code path, with a structured clone each way. */
async function inWorker(study: Study, rows: Rows, versions: number[], onProgress?: (p: ResultsProgress) => void): Promise<ComputedVersion[]> {
  const job = structuredClone(resultsJob(study, rows, { appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, versions, acceptBuildChange: false }));
  return structuredClone(await runResultsJob(job, onProgress));
}

async function pathologyRows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const D2 = 'tests/fixtures/pathology-eval';
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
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
  const p: AnalysisPlan = {
    ...base,
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
    ],
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    aggregation: { to: 'patient', rule: 'max' },
  };
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A'), await parseSlideScores(pick('product-b.tsv'), SALT, 'B')],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E1's made-up Ki-67 tables, read on the plan's continuous scale (#288 E2). */
async function ki67Rows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const DIR = 'tests/fixtures/pathology-ki67';
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${DIR}/${f}`)) });
  const p: AnalysisPlan = {
    ...draftPlan({
      title: 'Ki-67 in breast biopsies, local check',
      domain: 'pathology',
      intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring: {
      marker: 'ki67',
      antibody: { clone: 'MIB-1' },
      platform: 'Automated stainer, laboratory protocol 4',
      tissue: 'Breast, invasive carcinoma, core biopsy',
      method: 'global',
      guideline: { id: 'ikwg-ki67', year: 2021 },
      scale: {
        kind: 'continuous',
        measure: 'percent-positive-cells',
        min: 0,
        max: 100,
        cutoffs: [
          { value: 5, equalGoes: 'lower' },
          { value: 30, equalGoes: 'upper' },
        ],
        differences: { kind: 'absolute', logOffset: null },
      },
      primaryCutoff: 1,
      region: { source: 'whole-slide', label: null, annotationSha256: null },
    },
  };
  const scale = p.scoring!.scale;
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT, scale),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A', scale)],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E5's made-up immunostain cell study: the slide import with the reference's and a product's cell points. */
async function cellRows(matching: 'class-blind' | 'same-class'): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const DIR = 'tests/fixtures/pathology-ki67-cells';
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${DIR}/${f}`)) });
  const classes = {
    property: 'classification.name',
    values: { positive: ['Tumor: Positive', 'Positive'], negative: ['Tumor: Negative'], excluded: ['Stroma', 'Immune cells'] },
    matching,
    index: 'positive-of-positive-and-negative' as const,
    primary: 'index-agreement' as const,
  };
  const p: AnalysisPlan = {
    ...draftPlan({
      title: 'Ki-67 nuclei in breast biopsies, made-up check',
      domain: 'pathology',
      intendedUse: 'Mark Ki-67 positive and negative tumour nuclei.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '2.0' }],
      productUnderTest: 'A',
    }),
    thresholds: [{ productId: 'A', threshold: 0.2, positiveWhen: 'score>=threshold' }],
    matching: {
      criterion: 'centre-distance',
      threshold: 8,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: 4, y: 4, source: 'file' },
      ignoreLabels: [],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: { tissue: { source: 'none', modelSha256: null, modelThreshold: null }, areaMm2: 1, froc: null, counts: null, cellClasses: classes },
  };
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A')],
      cells: [await parseCellPoints(pick('reference-cells.geojson'), SALT, null, classes), await parseCellPoints(pick('product-a-cells.geojson'), SALT, 'A', classes)],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E3's made-up HER2 tables, read on the plan's ordinal scale. */
async function her2Rows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const { plan: ki67 } = await ki67Rows();
  const DIR = 'tests/fixtures/pathology-her2';
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${DIR}/${f}`)) });
  const p: AnalysisPlan = {
    ...ki67,
    title: 'HER2 in breast biopsies, local check',
    scoring: {
      ...ki67.scoring!,
      marker: 'her2',
      antibody: { clone: '4B5' },
      guideline: { id: 'asco-cap-her2', year: 2018 },
      scale: { kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' },
      primaryCutoff: 0,
    },
  };
  const scale = p.scoring!.scale;
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT, scale),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A', scale)],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E6's Ki-67 study with an annotated region, the region file and both positions files. */
async function regionRows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const { plan: ki67 } = await ki67Rows();
  const DIR = 'tests/fixtures/pathology-ki67-region';
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${DIR}/${f}`)) });
  const p: AnalysisPlan = {
    ...ki67,
    scoring: { ...ki67.scoring!, region: { source: 'annotated-region', label: 'Invasive tumour', annotationSha256: '970bc05a2f022c470e8f1620d6a3687771de94e522509ab6213cd384c0de881e' } },
  };
  const sc = p.scoring!;
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), SALT, sc.scale),
      outputs: [await parseSlideScores(pick('product-a.csv'), SALT, 'A', sc.scale)],
      scoringRegion: await parseScoringRegion(pick('region.geojson'), SALT, sc.region),
      positions: [await parseScoredPositions(pick('reference-positions.geojson'), SALT, null), await parseScoredPositions(pick('product-a-positions.geojson'), SALT, 'A')],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E4's Ki-67 study with three readers. */
async function readersRows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const { plan: ki67 } = await ki67Rows();
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const pick = (dir: string, f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${dir}/${f}`)) });
  const readers = [1, 2, 3].map((n) => ({ id: `R${n}`, name: `Reader ${n}` }));
  const p: AnalysisPlan = { ...ki67, scoring: { ...ki67.scoring!, readers: { readers, comparison: 'ccc' } } };
  const sc = p.scoring!.scale;
  const KI = 'tests/fixtures/pathology-ki67';
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick(KI, 'slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(pick(KI, 'reference.csv'), SALT, sc),
      outputs: [await parseSlideScores(pick(KI, 'product-a.csv'), SALT, 'A', sc)],
      readerOutputs: await Promise.all(readers.map((r, i) => parseSlideScores(pick('tests/fixtures/pathology-ki67-readers', `reader-${i + 1}.csv`), SALT, r.id, sc, 'reader-output'))),
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

/** E7's blur test: the e2e fixture's plan, the slide list, the main files and both QC files. */
async function slideQcRows(): Promise<{ plan: AnalysisPlan; rows: Rows; fingerprint: NonNullable<ReturnType<typeof joinSlideStudy>['fingerprint']> }> {
  const DIR = 'tests/fixtures/pathology-qc';
  const fixture = JSON.parse(readFileSync('e2e/fixtures/pathology-qc-study.json', 'utf8')) as { salt: string; draft: Study };
  const p = fixture.draft.draft!;
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${DIR}/${f}`)) });
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), fixture.salt, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), fixture.salt),
      outputs: [await parseSlideScores(pick('product-a.csv'), fixture.salt, 'A')],
      qcReference: await parseQcFlags(pick('qc-reference.csv'), fixture.salt, p.slideQc!, null),
      qcOutputs: [await parseQcFlags(pick('qc-product-q.csv'), fixture.salt, p.slideQc!, 'Q')],
    },
    p,
  );
  return { plan: p, rows: { units: s.units, slides: s.slides }, fingerprint: s.fingerprint! };
}

describe('the worker computes the in-page engine’s results, to the byte', () => {
  it('the engine fixture: the same digest as in the page, and still the engine’s pinned digest', async () => {
    expect(PINNED_DIGEST).toMatch(/^[0-9a-f]{64}$/);
    const study = await lockedStudy();
    // Not opened: exactly the engine test's call.
    const direct = computeStudyResults(study, UNITS, ctx);
    expect(await resultsDigest(direct)).toBe(PINNED_DIGEST);
    const [w] = await inWorker(study, { units: UNITS, slides: null }, [1]);
    expect(w!.digest).toBe(PINNED_DIGEST);
    expect(await resultsDigest(w!.results)).toBe(PINNED_DIGEST);
    expect(JSON.stringify(w!.results)).toBe(JSON.stringify(direct));

    // Opened through the gate, as the page does it.
    const page = await inPage(study, { units: UNITS, slides: null }, [1]);
    const [w2] = await inWorker(page.study, { units: UNITS, slides: null }, [1]);
    expect(w2!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w2!.results)).toBe(page.json[0]);
  });

  it('slides combined into patients (the pathology e2e study)', async () => {
    const { plan: p, rows, fingerprint } = await pathologyRows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_pathology_s3' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.unitLevel).toBe('patient');
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('a scored Ki-67 study on a continuous scale: agreement at the cut-offs and on the scale, the same to the byte (#288 E2)', async () => {
    const { plan: p, rows, fingerprint } = await ki67Rows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.scored!.products[0]!.cutoffs.map((c) => [c.value, c.primary])).toEqual([
      [30, true],
      [5, false],
    ]);
    expect(w!.results.scored!.products[0]!.continuous.icc.form).toBe('A,1');
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('PPV and NPV at the plan’s declared prevalences (#288 E10): yes/no, continuous and ordinal, the same to the byte', async () => {
    const prevalences = [
      { label: 'screening', value: 0.005, source: 'Regional cancer registry' },
      { label: 'referral', value: 0.08, source: 'Department audit' },
    ];
    const yesNo = await lockedStudy({ ...plan(), prevalences });
    const page = await inPage(yesNo, { units: UNITS, slides: null }, [1]);
    const [w] = await inWorker(page.study, { units: UNITS, slides: null }, [1]);
    expect(w!.results.products[0]!.analyses[0]!.predictive!.declared.map((d) => d.label)).toEqual(['screening', 'referral']);
    expect(w!.digest).toBe(page.digests[0]);
    expect(w!.digest).not.toBe(PINNED_DIGEST);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);

    const k = await ki67Rows();
    const scored = await lockStudy(await createStudy({ ...k.plan, prevalences }, { ...ctx, id: 'study_e10_ki67' }), k.fingerprint, ctx);
    const sPage = await inPage(scored, k.rows, [1]);
    const [sw] = await inWorker(sPage.study, k.rows, [1]);
    expect(sw!.results.scored!.products[0]!.cutoffs[0]!.analyses[0]!.predictive!.declared).toHaveLength(2);
    expect(sw!.digest).toBe(sPage.digests[0]);
    expect(JSON.stringify(sw!.results)).toBe(sPage.json[0]);

    // An ordinal scale (#288 E3): the same at each level cut-off.
    const h = await her2Rows();
    const ordinal = await lockStudy(await createStudy({ ...h.plan, prevalences }, { ...ctx, id: 'study_e10_her2' }), h.fingerprint, ctx);
    const oPage = await inPage(ordinal, h.rows, [1]);
    const [ow] = await inWorker(oPage.study, h.rows, [1]);
    expect(ow!.results.scored!.kind).toBe('ordinal');
    expect(ow!.results.scored!.products[0]!.cutoffs.every((c) => c.analyses.every((a) => a.predictive!.declared.length === 2))).toBe(true);
    expect(ow!.digest).toBe(oPage.digests[0]);
    expect(JSON.stringify(ow!.results)).toBe(oPage.json[0]);
  });

  it('a HER2 study on an ordinal scale: cut-offs, the confusion table and kappa, the same to the byte (#288 E3)', async () => {
    const { plan: p, rows, fingerprint } = await her2Rows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_her2' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.scored!.kind).toBe('ordinal');
    expect(w!.results.scored!.products[0]!.ordinal!.weighted.weights).toBe('quadratic');
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('an immunostain cell study by cell class, class-blind and same-class: the same to the byte (#288 E5)', async () => {
    for (const matching of ['class-blind', 'same-class'] as const) {
      const { plan: p, rows, fingerprint } = await cellRows(matching);
      const study = await lockStudy(await createStudy(p, { ...ctx, id: `study_e5_${matching}` }), fingerprint, ctx);
      const page = await inPage(study, rows, [1]);
      const [w] = await inWorker(page.study, rows, [1]);
      const c = w!.results.detection!.products[0]!.analyses[0]!.classes!;
      expect(c.matching).toBe(matching);
      expect(c.index.agreement.n).toBe(8);
      expect(w!.digest).toBe(page.digests[0]);
      expect(JSON.stringify(w!.results)).toBe(page.json[0]);
    }
  });

  it('a Ki-67 study with a locked scoring region: the region check, the same to the byte (#288 E6)', async () => {
    const { plan: p, rows, fingerprint } = await regionRows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67_region' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.scored!.regionCheck.sources.map((x) => x.breaking)).toEqual([0, 1]);
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('a Ki-67 study with three readers: readers against the product, the same to the byte (#288 E4)', async () => {
    const { plan: p, rows, fingerprint } = await readersRows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67_readers' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.scored!.readers!.comparisons.map((x) => x.measure)).toEqual(['sensitivity', 'specificity', 'ccc']);
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('a slide-QC study (#288 E7): the QC product’s flags and the main endpoint with and without the flagged slides, the same to the byte', async () => {
    const { plan: p, rows, fingerprint } = await slideQcRows();
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_slide_qc' }), fingerprint, ctx);
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.slideQc!.mainEndpoint.views.map((v) => v.slides)).toEqual([8, 4]);
    expect(w!.results.slideQc!.products[0]!.levels.map((l) => l.units)).toEqual([7, 105]);
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('a study amended after its results were opened: both versions, in the page’s order', async () => {
    const opened = await openResults(await lockedStudy(), ctx);
    const amended = await amendStudy(
      opened.study,
      { plan: { ...opened.study.versions[0]!.plan, thresholds: [{ productId: 'A', threshold: 0.4, positiveWhen: 'score>=threshold' }, { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' }] }, reason: 'The protocol names 0.40 as the operating point.' },
      ctx,
    );
    const page = await inPage(amended, { units: UNITS, slides: null }, [1, 2]);
    const w = await inWorker(page.study, { units: UNITS, slides: null }, [1, 2]);
    expect(w.map((c) => c.digest)).toEqual(page.digests);
    expect(w.map((c) => c.results.status.primary)).toEqual([true, false]);
    expect(page.digests[0]).not.toBe(page.digests[1]);
  });

  it('the site case-mix standardisation (#258 S5): the Simpson fixture through the worker, to the byte', async () => {
    const CM = join(__dirname, 'fixtures', 'casemix');
    const units = JSON.parse(readFileSync(join(CM, 'units.json'), 'utf8')) as EvalUnit[];
    const refs = JSON.parse(readFileSync(join(CM, 'refs.json'), 'utf8')) as { resamples: number; seed: number };
    const base = plan();
    const p: AnalysisPlan = {
      ...base,
      products: [base.products[0]!],
      endpoints: { primary: base.endpoints.primary, secondary: [] },
      thresholds: [base.thresholds[0]!],
      vendorPairs: [],
      caseMix: {
        siteField: 'site',
        strata: ['lesion_size'],
        standard: 'pooled',
        standardSite: null,
        metric: 'sensitivity',
        productId: 'A',
        method: 'direct-standardisation',
        interval: 'cluster-bootstrap',
        comparison: { a: 'site-a', b: 'site-b' },
        crossCheck: 'mantel-haenszel',
      },
      bootstrap: { resamples: refs.resamples, seed: refs.seed, cluster: 'patient' },
    };
    const study = await lockStudy(await createStudy(p, { ...ctx, id: 'study_s5' }), buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]), ctx);
    const rows = { units, slides: null };
    const page = await inPage(study, rows, [1]);
    const [w] = await inWorker(page.study, rows, [1]);
    expect(w!.results.caseMix!.analyses[0]!.sites.map((s) => s.site)).toEqual(['site-a', 'site-b']);
    expect(w!.digest).toBe(page.digests[0]);
    expect(JSON.stringify(w!.results)).toBe(page.json[0]);
  });

  it('the real worker file, given the job by message, posts the same results', async () => {
    const study = (await inPage(await lockedStudy(), { units: UNITS, slides: null }, [1])).study;
    const job = resultsJob(study, { units: UNITS, slides: null }, { appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, versions: [1], acceptBuildChange: false });
    const posted: ResultsMessage[] = [];
    const scope: { onmessage: ((e: MessageEvent<ResultsJob>) => void) | null; postMessage(m: ResultsMessage): void } = {
      onmessage: null,
      postMessage: (m) => posted.push(structuredClone(m)),
    };
    vi.stubGlobal('self', scope);
    await import('../src/workers/results.worker');
    scope.onmessage!({ data: structuredClone(job) } as MessageEvent<ResultsJob>);
    await vi.waitFor(() => expect(posted.at(-1)?.type).toBe('done'), { timeout: 20_000 });
    const done = posted.at(-1) as Extract<ResultsMessage, { type: 'done' }>;
    const [expected] = await inWorker(study, { units: UNITS, slides: null }, [1]);
    expect(done.computed[0]!.digest).toBe(expected!.digest);
    // Every bootstrap ends with a message saying so.
    const progress = posted.filter((m): m is Extract<ResultsMessage, { type: 'progress' }> => m.type === 'progress');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.filter((m) => m.done === m.total).length).toBe(Math.max(...progress.map((m) => m.interval)));
  });
});

describe('progress', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('hearing the draws changes no number', async () => {
    const study = await lockedStudy();
    const heard: [number, number][] = [];
    const r = withBootstrapProgress((d, t) => heard.push([d, t]), () => computeStudyResults(study, UNITS, ctx));
    expect(await resultsDigest(r)).toBe(PINNED_DIGEST);
    expect(heard.length).toBeGreaterThan(0);
    // Outside the hook nothing is reported.
    const before = heard.length;
    computeStudyResults(study, UNITS, ctx);
    expect(heard.length).toBe(before);
  });

  it('each bootstrap counts from 0 to B, with the interval number', async () => {
    const study = await lockedStudy();
    const seen: ResultsProgress[] = [];
    await inWorker(study, { units: UNITS, slides: null }, [1], (p) => seen.push(p));
    const B = REFS.resamples;
    expect(seen.every((p) => p.total === B && p.version === 1 && p.versions === 1)).toBe(true);
    for (let k = 1; k <= Math.max(...seen.map((p) => p.interval)); k++) {
      const ds = seen.filter((p) => p.interval === k).map((p) => p.done);
      expect(ds[0]).toBe(0);
      expect(ds.at(-1)).toBe(B);
      expect(ds).toEqual([...ds].sort((a, b) => a - b));
    }
  });
});

describe('what crosses to the worker', () => {
  it('no file name, no profile name, no other audit record, and only the unit fields the engine reads', async () => {
    const { plan: p, rows, fingerprint } = await pathologyRows();
    const study = (await inPage(await lockStudy(await createStudy(p, { ...ctx, id: 'study_x' }), fingerprint, ctx), rows, [1])).study;
    const units = rows.units.map((u) => ({ ...u, sourceFile: 'scores-from-hospital.csv' }) as EvalUnit);
    const job = resultsJob(study, { units, slides: rows.slides }, { appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, versions: [1], acceptBuildChange: false });
    const text = JSON.stringify(job);
    for (const name of ['slides.csv', 'reference.csv', 'product-a.csv', 'product-b.tsv', 'scores-from-hospital.csv', 'Dr A']) expect(text, name).not.toContain(name);
    expect(job.study.audit.map((r) => r.kind)).toEqual(['results.opened']);
    expect(Object.keys(job.study.audit[0]!.data)).toEqual(['headLockSha256']);
    const allowed = new Set(['unitId', 'clusterId', 'level', 'strata', 'reference', 'scores', 'findings', 'tissue']);
    for (const u of job.units) for (const k of Object.keys(u)) expect(allowed.has(k), k).toBe(true);
    for (const s of job.slides!) expect(Object.keys(s).sort()).toEqual(['partKey', 'slideKey']);
  });

  it('an error that is not the engine’s is told by its kind only', () => {
    expect(jobErrorMessage(new TypeError('Cannot read properties of undefined (reading "EX-01000")'))).toBe('The results could not be computed (TypeError).');
    expect(jobErrorMessage('PT-001')).toBe('The results could not be computed (Error).');
  });
});

/** A worker that runs the job in this thread on the next tick, as results.worker.ts does. */
class FakeWorker {
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  terminated = false;
  constructor(private readonly behave: 'run' | 'fail-to-load' | 'post-error' = 'run') {}
  addEventListener(type: string, fn: (e: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, e: unknown) {
    if (!this.terminated) for (const fn of this.listeners[type] ?? []) fn(e);
  }
  postMessage(job: ResultsJob) {
    setTimeout(() => {
      if (this.behave === 'fail-to-load') return this.emit('error', { message: 'could not load' });
      const send = (m: ResultsMessage) => this.emit('message', { data: structuredClone(m) });
      if (this.behave === 'post-error') return send({ type: 'error', message: 'The results could not be computed (TypeError).' });
      void runResultsJob(structuredClone(job), (p) => send({ type: 'progress', ...p })).then((computed) => send({ type: 'done', computed }));
    }, 0);
  }
  terminate() {
    this.terminated = true;
  }
}

describe('runResults', () => {
  const job = async () => resultsJob(await lockedStudy(), { units: UNITS, slides: null }, { appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, versions: [1], acceptBuildChange: false });

  it('in a worker: progress, the pinned digest, and the worker is let go', async () => {
    const w = new FakeWorker();
    const seen: ResultsProgress[] = [];
    const r = await runResults(await job(), { makeWorker: () => w as unknown as Worker, onProgress: (p) => seen.push(p) }).result;
    expect(r[0]!.digest).toBe(PINNED_DIGEST);
    expect(seen.length).toBeGreaterThan(0);
    expect(w.terminated).toBe(true);
  });

  it('without a worker (node), runs in the page, says so, and gives the same digest', async () => {
    expect(typeof Worker).toBe('undefined');
    let said = false;
    const r = await runResults(await job(), { onInPage: () => (said = true) }).result;
    expect(said).toBe(true);
    expect(r[0]!.digest).toBe(PINNED_DIGEST);
  });

  it('a worker that cannot load: the job runs in the page instead', async () => {
    const w = new FakeWorker('fail-to-load');
    let said = false;
    const r = await runResults(await job(), { makeWorker: () => w as unknown as Worker, onInPage: () => (said = true) }).result;
    expect(said).toBe(true);
    expect(r[0]!.digest).toBe(PINNED_DIGEST);
  });

  it('cancel stops the worker and no result arrives', async () => {
    const w = new FakeWorker();
    const run = runResults(await job(), { makeWorker: () => w as unknown as Worker });
    run.cancel();
    await expect(run.result).rejects.toBeInstanceOf(ResultsCancelled);
    expect(w.terminated).toBe(true);
  });

  it('a cancelled in-page run never delivers', async () => {
    const run = runResults(await job(), { makeWorker: () => null });
    run.cancel();
    await expect(run.result).rejects.toBeInstanceOf(ResultsCancelled);
  });

  it('an error from the worker is shown as sent', async () => {
    const w = new FakeWorker('post-error');
    await expect(runResults(await job(), { makeWorker: () => w as unknown as Worker }).result).rejects.toThrow('The results could not be computed (TypeError).');
  });

  it('the gate still runs in the worker: a study with no lock is refused', async () => {
    const unlocked = await createStudy(plan(), { ...ctx, id: 'study_2' });
    const j = resultsJob(unlocked, { units: UNITS, slides: null }, { appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, versions: [1], acceptBuildChange: false });
    await expect(runResultsJob(j)).rejects.toThrow();
    expect(() => lockedAnalysis(unlocked, ctx)).toThrow();
  });
});
