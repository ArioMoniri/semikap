/**
 * Slide-QC flag evaluation (#288 E7): the plan's `slideQc` section, the QC
 * reference and flag files, and the results.
 *
 * - The plan: a plan without the section hashes as before (the pinned
 *   digests of the other tests are unchanged), and every leaf of the section
 *   enters the hash; what is refused.
 * - The files: ids pseudonymised with the slide list's salt, accession-like
 *   ids refused without echoing them, classes and tile positions checked; the
 *   files are new data-fingerprint roles, and a study without them keeps its
 *   fingerprint.
 * - The results, on a small case worked by hand: sensitivity, specificity
 *   and PPV per class and for any flag, at slide and tile level, each with n,
 *   the cluster bootstrap first and the Wilson interval second (Wilson pinned
 *   to R's prop.test in scripts/stats_refs_e7.R); the main endpoint with and
 *   without the flagged slides, by the engine itself.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseQcFlags } from '../src/lib/pathology/eval/slide-qc';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { slidePseudonym } from '../src/lib/pathology/eval/ids';
import { buildDataFingerprint, dataSha256, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan, type SlideQcPlan } from '../src/lib/plan/plan';
import { createStudy, lockedAnalysis, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeResults, resultsDigest } from '../src/lib/results/engine';
import { verdictFor } from '../src/lib/results/format';
import { pageVersion } from '../src/lib/results/page';
import { wilson } from '../src/lib/stats/proportions';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit, QcAssessed } from '../src/lib/study/eval-unit';

const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ctx: StudyContext = { actor: 'Dr Q', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const csv = (name: string, text: string) => ({ name, bytes: new TextEncoder().encode(text) });
const R = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'slide-qc', 'wilson.json'), 'utf8')) as {
  source: string;
  refs: { x: number; n: number; wilson95: [number, number]; wilson90: [number, number] }[];
};

const QC: SlideQcPlan = {
  products: [{ id: 'Q', name: 'QC product Q', version: '2.0' }],
  flagClasses: ['blur', 'fold'],
  unit: 'tile',
  tileSizePx: 16,
  reference: { description: 'Two pathologists, consensus' },
  mainEndpoint: { primary: 'all-slides' },
};

function basePlan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Slide QC, local check',
      domain: 'pathology',
      intendedUse: 'Detect tumour on H&E slides.',
      population: { description: 'Made-up resections', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
  };
}
const qcPlan = (qc: Partial<SlideQcPlan> = {}): AnalysisPlan => ({ ...basePlan(), slideQc: { ...structuredClone(QC), ...qc } });

describe('the plan’s slideQc section (#288 E7)', () => {
  it('a plan without it has no key and hashes as before; with it, every leaf enters the hash', async () => {
    const p = basePlan();
    expect('slideQc' in p).toBe(false);
    expect(validatePlan(qcPlan())).toEqual([]);
    const without = await planSha256(p);
    const withQc = qcPlan();
    const base = await planSha256(withQc);
    expect(base).not.toBe(without);
    // Every leaf of the section changes the hash.
    const edits: ((q: SlideQcPlan) => void)[] = [
      (q) => (q.products[0]!.id = 'R'),
      (q) => (q.products[0]!.name = 'Other'),
      (q) => (q.products[0]!.version = '2.1'),
      (q) => (q.flagClasses[1] = 'pen-mark'),
      (q) => (q.unit = 'slide'),
      (q) => (q.tileSizePx = 32),
      (q) => (q.reference.description = 'One pathologist'),
      (q) => (q.mainEndpoint.primary = 'without-flagged'),
    ];
    for (const e of edits) {
      const c = structuredClone(withQc);
      e(c.slideQc!);
      expect(await planSha256(c)).not.toBe(base);
    }
  });

  it('refuses null, a radiology plan, ids shared with the main products, bad classes and a tile size that does not fit the unit', () => {
    expect(validatePlan({ ...basePlan(), slideQc: null })).toEqual(['slideQc: leave it out when the plan evaluates no slide-QC product']);
    expect(validatePlan(qcPlan({ products: [{ id: 'A', name: 'X', version: '1' }] }))).toEqual([
      'slideQc.products: the id "A" is already a product of the main endpoint; give the QC product its own id',
    ]);
    expect(validatePlan(qcPlan({ flagClasses: ['Blur', 'none', 'fold', 'fold'] }))).toEqual([
      'slideQc.flagClasses[0]: use lower-case words joined by hyphens, for example blur or pen-mark',
      'slideQc.flagClasses[1]: none is not a flag class (a row with no class means no flag)',
      'slideQc.flagClasses: "fold" is listed twice',
    ]);
    expect(validatePlan(qcPlan({ unit: 'slide' }))).toEqual(['slideQc.tileSizePx: tiles need their size in level-0 pixels, and whole slides have none (null)']);
    expect(validatePlan(qcPlan({ tileSizePx: null }))).toEqual(['slideQc.tileSizePx: tiles need their size in level-0 pixels, and whole slides have none (null)']);
    expect(validatePlan(qcPlan({ products: [] }))).toEqual(['slideQc.products needs at least 1 item']);
    const rad = { ...draftPlan({ title: 't', domain: 'radiology', intendedUse: 'u', population: { description: 'd', sites: ['s'] }, products: [{ id: 'A', name: 'A', version: '1' }], productUnderTest: 'A' }), thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' as const }], slideQc: QC };
    expect(validatePlan(rad)).toContain('slideQc is for pathology slides; leave it out');
  });
});

describe('the QC reference and flag files (#288 E7)', () => {
  it('pseudonymises slide ids with the slide list’s salt, reads tiles and classes, and lists each assessed tile once', async () => {
    const f = await parseQcFlags(csv('ref.csv', 'slide_id,x,y,flag\nS1,0,0,Blur\nS1,0,0,fold\nS1,16,0,\nS1,0,16,none\nS2,32,16,blur\n'), SALT, QC, null);
    const s1 = await slidePseudonym(SALT, 'slide', 'S1');
    expect([...f.slides.keys()]).toEqual([s1, await slidePseudonym(SALT, 'slide', 'S2')]);
    expect(f.slides.get(s1)).toEqual([
      { tile: { x: 0, y: 0 }, flags: ['blur', 'fold'] },
      { tile: { x: 16, y: 0 }, flags: [] },
      { tile: { x: 0, y: 16 }, flags: [] },
    ]);
    expect(f.file.role).toBe('qc-reference');
    expect(f.file.productId).toBeNull();
    expect(JSON.stringify([...f.slides])).not.toMatch(/"S1"|"S2"/);
    const q = await parseQcFlags(csv('q.csv', 'slide,product,flag\nS1,Q,blur\nS2,Q,\n'), SALT, { ...QC, unit: 'slide', tileSizePx: null }, 'Q');
    expect(q.file).toMatchObject({ role: 'qc-output', productId: 'Q' });
    expect(q.slides.get(s1)).toEqual([{ tile: null, flags: ['blur'] }]);
  });

  it('refuses an accession-like id by row without echoing it, and keeps nothing', async () => {
    const bad = 'slide_id,x,y,flag\nS1,0,0,blur\nS24-012345 A1,0,0,\n';
    const e = await parseQcFlags(csv('S24-012345.csv', bad), SALT, QC, null).catch((x: Error) => x);
    expect((e as Error).message).toBe(
      'QC reference file: column "slide id", row 3: this looks like an accession number. Use the pseudonymous slide ids of the slide list. Nothing from this file was kept.',
    );
    expect((e as Error).message).not.toContain('012345');
  });

  it('refuses a class the plan does not have, a tile off the plan’s grid, tile positions on a whole-slide plan, and another product’s rows', async () => {
    const msg = (p: Promise<unknown>) => p.then(() => 'no error', (e: Error) => e.message);
    expect(await msg(parseQcFlags(csv('a.csv', 'slide_id,x,y,flag\nS1,0,0,smudge\n'), SALT, QC, null))).toBe(
      'QC reference file: row 2: the flag class is not one of the plan’s (blur, fold). Leave the cell empty, or write none, when a tile was assessed and not flagged. Nothing from this file was kept.',
    );
    expect(await msg(parseQcFlags(csv('a.csv', 'slide_id,x,y,flag\nS1,8,0,blur\nS1,0,-16,\nS1,0,1.5,\n'), SALT, QC, null))).toBe(
      'QC reference file: rows 2, 3 and 4: the tile’s x and y must be whole level-0 pixel positions on the plan’s 16-pixel tile grid (multiples of 16). Nothing from this file was kept.',
    );
    expect(await msg(parseQcFlags(csv('a.csv', 'slide_id,flag\nS1,blur\n'), SALT, QC, 'Q'))).toBe(
      'QC flag file: the plan flags tiles, so each row needs the tile’s x and y in level-0 pixels (columns x and y).',
    );
    expect(await msg(parseQcFlags(csv('a.csv', 'slide_id,x,y,flag\nS1,0,0,blur\n'), SALT, { ...QC, unit: 'slide', tileSizePx: null }, 'Q'))).toBe(
      'QC flag file: row 2 give a tile position, but the plan flags whole slides. Nothing from this file was kept.',
    );
    expect(await msg(parseQcFlags(csv('a.csv', 'slide_id,product,x,y,flag\nS1,R,0,0,blur\n'), SALT, QC, 'Q'))).toBe('QC flag file: row 2 name another product than "Q". Save one file per QC product.');
  });

  it('are locked data: new fingerprint roles, and a study without them keeps its fingerprint', async () => {
    const p = qcPlan();
    const manifest = await parseSlideManifest(csv('slides.csv', 'slide_id,patient_id\nS1,P1\nS2,P1\nS3,P2\n'), SALT, p.slideIds!);
    const reference = await parseSlideReference(csv('ref.csv', 'slide_id,reference\nS1,1\nS2,0\nS3,1\n'), SALT);
    const outputs = [await parseSlideScores(csv('a.csv', 'slide_id,score\nS1,0.9\nS2,0.2\nS3,0.4\n'), SALT, 'A')];
    const qcReference = await parseQcFlags(csv('qr.csv', 'slide_id,x,y,flag\nS1,0,0,blur\n'), SALT, QC, null);
    const qcOutputs = [await parseQcFlags(csv('qq.csv', 'slide_id,x,y,flag\nS1,0,0,blur\n'), SALT, QC, 'Q')];
    const plain = joinSlideStudy({ manifest, reference, outputs }, basePlan());
    const withQc = joinSlideStudy({ manifest, reference, outputs, qcReference, qcOutputs }, p);
    expect(withQc.check.problems).toEqual([]);
    expect(withQc.check.notes).toEqual([
      '3 slide(s) have no SHA-256 in the slide list, so they cannot be checked when opened.',
      'QC reference file: 2 slide(s) have no line, so they are not assessed for QC and are not flagged.',
    ]);
    expect(withQc.fingerprint!.files.map((f) => [f.role, f.productId])).toEqual([
      ['reference', null],
      ['output', 'A'],
      ['slide-manifest', null],
      ['qc-reference', null],
      ['qc-output', 'Q'],
    ]);
    // Without the QC files the fingerprint is the D2 one, built from the same three files as before.
    expect(await dataSha256(plain.fingerprint!)).toBe(await dataSha256(buildDataFingerprint([manifest.file, reference.file, outputs[0]!.file], [])));
    expect(plain.units.every((u) => !('slideQc' in u))).toBe(true);
    // The plan asks for the files: each is needed, and one of another plan is refused.
    expect(joinSlideStudy({ manifest, reference, outputs, qcOutputs }, p).check.problems).toEqual(['QC reference file: the plan evaluates a slide-QC product; load the study’s QC reference file.']);
    expect(joinSlideStudy({ manifest, reference, outputs, qcReference }, p).check.problems).toEqual(['QC flag file for "Q": none was loaded. Load the flags this QC product gave.']);
    expect(joinSlideStudy({ manifest, reference, outputs, qcReference, qcOutputs }, basePlan()).check.problems).toEqual([
      'QC files: the plan evaluates no slide-QC product, so it takes no QC reference or flag file.',
    ]);
  });
});

// ---------------------------------------------------------------------------
// A small case worked by hand
// ---------------------------------------------------------------------------

const T = (x: number, y: number, ...flags: string[]): QcAssessed => ({ tile: { x, y }, flags });
/**
 * Three slides: S1 and S2 of patient P1, S3 of P2.
 * - S1: the reference flags tile (0,0) blur and (0,16) fold; (16,0) is clean.
 *   Q flags (0,0) and (16,0) blur, not (0,16), and a tile (32,32) the
 *   reference did not assess.
 * - S2: the reference assessed (0,0) and (16,0), both clean; Q has (0,0)
 *   only, clean: (16,0) has no output.
 * - S3: no reference line (not assessed); Q flags (0,0) fold.
 * Main endpoint (Product A at 0.5): S1 positive, called; S2 negative, not
 * called; S3 positive, missed.
 */
const SMALL: EvalUnit[] = [
  { unitId: 's1', clusterId: 'P1', level: 'slide', strata: {}, reference: { positive: true }, scores: { A: 0.9 }, slideQc: { reference: [T(0, 0, 'blur'), T(16, 0), T(0, 16, 'fold')], products: { Q: [T(0, 0, 'blur'), T(16, 0, 'blur'), T(0, 16), T(32, 32, 'blur')] } } },
  { unitId: 's2', clusterId: 'P1', level: 'slide', strata: {}, reference: { positive: false }, scores: { A: 0.2 }, slideQc: { reference: [T(0, 0), T(16, 0)], products: { Q: [T(0, 0)] } } },
  { unitId: 's3', clusterId: 'P2', level: 'slide', strata: {}, reference: { positive: true }, scores: { A: 0.4 }, slideQc: { reference: null, products: { Q: [T(0, 0, 'fold')] } } },
];

const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 10, bytesSha256: c.repeat(64), contentSha256: c.repeat(64) });

async function engine(p: AnalysisPlan) {
  const data = buildDataFingerprint([file('slide-manifest', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('qc-reference', 'd'), file('qc-output', 'e', 'Q')], []);
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e7' }), data, ctx);
  return (units: readonly EvalUnit[]) => computeResults(lockedAnalysis(s, ctx), units);
}

const counts = (m: { numerator: number; denominator: number; estimate: number | null }) => [m.numerator, m.denominator, m.estimate];

describe('slide-QC results, worked by hand (#288 E7)', () => {
  it('tiles clustered by slide: per class and for any flag, with n and what is left out', async () => {
    const r = (await engine({ ...qcPlan(), bootstrap: { resamples: 500, seed: 7, cluster: 'patient' } }))(SMALL);
    const q = r.slideQc!.products[0]!;
    // S1's tile (32,32), and S3's (0,0): the reference assessed neither.
    expect(q.tilesNotInReference).toBe(2);
    const tile = q.levels.find((l) => l.level === 'tile')!;
    expect([tile.units, tile.clusters, tile.noOutput, tile.resampled]).toEqual([4, 2, 1, 'slide']);
    const by = (k: string | null) => tile.classes.find((c) => c.flagClass === k)!;
    expect(tile.classes.map((c) => c.flagClass)).toEqual([null, 'blur', 'fold']);
    expect([counts(by(null).sensitivity), counts(by(null).specificity), counts(by(null).ppv)]).toEqual([[1, 2, 0.5], [1, 2, 0.5], [1, 2, 0.5]]);
    expect([counts(by('blur').sensitivity), counts(by('blur').specificity), counts(by('blur').ppv)]).toEqual([[1, 1, 1], [2, 3, 2 / 3], [1, 2, 0.5]]);
    expect([counts(by('fold').sensitivity), counts(by('fold').specificity), counts(by('fold').ppv)]).toEqual([[0, 1, 0], [3, 3, 1], [0, 0, null]]);
    expect(by('fold').ppv.reason).toBe('Not estimable: no tiles the product flags for fold.');
    // Named intervals: the slide bootstrap first, Wilson second, with the independence note.
    const m = by('blur').specificity;
    expect(m.primaryInterval).toBe('cluster-bootstrap');
    expect(m.bootstrap).toMatchObject({ method: 'cluster-bootstrap', resampled: 'slide', clusters: 2, units: 4, B: 500, seed: 7 });
    expect(m.wilson.note).toBe('Assumes the tiles are independent; slides have more than one tile.');
    expect(m.denominatorLabel).toBe('tiles the QC reference does not flag for blur');
  });

  it('slides: a slide carries a class when any of its tiles does; the plan’s patients are resampled', async () => {
    const r = (await engine({ ...qcPlan(), bootstrap: { resamples: 500, seed: 7, cluster: 'patient' } }))(SMALL);
    const slide = r.slideQc!.products[0]!.levels[0]!;
    expect([slide.level, slide.units, slide.clusters, slide.noOutput, slide.resampled]).toEqual(['slide', 2, 1, 0, 'patient']);
    const by = (k: string | null) => slide.classes.find((c) => c.flagClass === k)!;
    expect([counts(by(null).sensitivity), counts(by(null).specificity), counts(by(null).ppv)]).toEqual([[1, 1, 1], [1, 1, 1], [1, 1, 1]]);
    expect([counts(by('fold').sensitivity), counts(by('fold').specificity), counts(by('fold').ppv)]).toEqual([[0, 1, 0], [1, 1, 1], [0, 0, null]]);
    // One patient: the bootstrap cannot vary, and says so; Wilson is there beside it.
    expect(by(null).sensitivity.bootstrap.clusters).toBe(1);
    expect(r.slideQc!.reference).toEqual({
      slides: 3,
      assessedSlides: 2,
      tiles: 5,
      flagged: [
        { flagClass: null, slides: 1, tiles: 2 },
        { flagClass: 'blur', slides: 1, tiles: 1 },
        { flagClass: 'fold', slides: 1, tiles: 1 },
      ],
    });
  });

  it('the main endpoint by the engine itself, on every slide and without the slides the reference flags, the plan’s primary named', async () => {
    for (const primary of ['all-slides', 'without-flagged'] as const) {
      const p = { ...qcPlan({ mainEndpoint: { primary } }), bootstrap: { resamples: 200, seed: 3, cluster: 'patient' as const } };
      const run = await engine(p);
      const r = run(SMALL);
      const me = r.slideQc!.mainEndpoint;
      expect(me.primary).toBe(primary);
      expect(me.flaggedSlides).toBe(1);
      expect(me.views.map((v) => [v.view, v.primary, v.slides])).toEqual([
        ['all-slides', primary === 'all-slides', 3],
        ['without-flagged', primary === 'without-flagged', 2],
      ]);
      // Every slide: the engine's own primary endpoint, to the byte.
      expect(me.views[0]!.endpoint).toEqual(r.endpoints[0]);
      // Without S1: S2 and S3, sensitivity 0 of 1; the same as the engine on those slides alone, but
      // for the primary interval, which is the whole study's (UI test 2, finding 3): S1 and S2 are
      // one patient, so the patient bootstrap is primary on every slide, and stays so without S1.
      const alone = run(SMALL.filter((u) => u.unitId !== 's1'));
      const all = me.views[0]!.endpoint!.analyses[0]!.measure;
      expect(all.kind === 'proportion' && all.primaryInterval).toBe('cluster-bootstrap');
      const solo = alone.endpoints[0]!;
      expect(solo.analyses[0]!.measure).toMatchObject({ primaryInterval: 'wilson' });
      expect(me.views[1]!.endpoint).toEqual({ ...solo, analyses: solo.analyses.map((a) => ({ ...a, measure: { ...a.measure, primaryInterval: 'cluster-bootstrap' } })) });
      const m = me.views[1]!.endpoint!.analyses[0]!.measure;
      expect(m.kind === 'proportion' && [m.numerator, m.denominator]).toEqual([0, 1]);
      // The rest of the results is the plan's results on every slide.
      expect(r.endpoints[0]!.analyses[0]!.measure).toMatchObject({ numerator: 1, denominator: 2 });
    }
  });

  it('a plan without slideQc gives results without the key, and shuffled units give the same digest', async () => {
    const plain = (await engine(basePlan()))(SMALL.map(({ slideQc: _q, ...u }) => u));
    expect('slideQc' in plain).toBe(false);
    const run = await engine({ ...qcPlan(), bootstrap: { resamples: 300, seed: 11, cluster: 'patient' } });
    const a = await resultsDigest(run(SMALL));
    const shuffled = [...SMALL].reverse().map((u) => ({ ...u, slideQc: { reference: u.slideQc!.reference && [...u.slideQc!.reference].reverse(), products: { Q: [...u.slideQc!.products.Q!].reverse() } } }));
    expect(await resultsDigest(run(shuffled))).toBe(a);
  });

  it('every slide flagged: the view without them says so, with no numbers', async () => {
    const all = SMALL.map((u) => ({ ...u, slideQc: { reference: [T(0, 0, 'blur')], products: { Q: [T(0, 0)] } } }));
    const r = (await engine({ ...qcPlan(), bootstrap: { resamples: 100, seed: 1, cluster: 'patient' } }))(all);
    const v = r.slideQc!.mainEndpoint.views[1]!;
    expect([v.slides, v.endpoint, v.reason]).toEqual([0, null, 'Not computed: the QC reference flags every slide, so none is left.']);
  });
});

describe('the page: the verdict is read from the view the plan names primary (#288 E7)', () => {
  const status = { version: 1, primary: true, label: 'Version 1', banner: null, verdictAllowed: true, lockedAt: ctx.now };
  const withTarget = (primary: SlideQcPlan['mainEndpoint']['primary']): AnalysisPlan => {
    const p = { ...qcPlan({ mainEndpoint: { primary } }), bootstrap: { resamples: 200, seed: 5, cluster: 'patient' as const } };
    return { ...p, endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, target: 0.4 } } };
  };

  it('without the flagged slides when the plan says so, and the endpoint line says on which slides', async () => {
    for (const primary of ['all-slides', 'without-flagged'] as const) {
      const p = withTarget(primary);
      const r = (await engine(p))(SMALL);
      const page = pageVersion(r, p, status, 1);
      const view = r.slideQc!.mainEndpoint.views.find((v) => v.view === primary)!;
      expect(page.verdict).toEqual(verdictFor(view.endpoint!.analyses[0]!.measure, p.endpoints.primary, { allowed: true, alpha: p.alpha }));
      expect(page.endpoint.endsWith(', on the slides the QC reference does not flag.')).toBe(primary === 'without-flagged');
      expect(page.slideQc!.main.views.map((v) => [v.view, v.primary])).toEqual([
        ['all-slides', primary === 'all-slides'],
        ['without-flagged', primary === 'without-flagged'],
      ]);
    }
  });

  it('no verdict when the primary view has no slide left', async () => {
    const p = withTarget('without-flagged');
    const all = SMALL.map((u) => ({ ...u, slideQc: { reference: [T(0, 0, 'blur')], products: { Q: [T(0, 0)] } } }));
    const page = pageVersion((await engine(p))(all), p, status, 1);
    expect(page.verdict).toEqual({ kind: 'not-estimable', headline: 'No verdict: the primary endpoint could not be estimated', detail: 'Not computed: the QC reference flags every slide, so none is left.' });
    expect(page.slideQc!.main.views[1]).toMatchObject({ measure: null, reason: 'Not computed: the QC reference flags every slide, so none is left.' });
  });
});

describe('Wilson intervals against R prop.test (scripts/stats_refs_e7.R)', () => {
  it(`every hand-worked count, at 95% and 90% (${R.source})`, () => {
    expect(R.source).toBe('R 4.3.3, stats::prop.test(correct = FALSE)');
    for (const ref of R.refs) {
      for (const [alpha, want] of [
        [0.05, ref.wilson95],
        [0.1, ref.wilson90],
      ] as const) {
        const w = wilson(ref.x, ref.n, alpha);
        expect(w.low, `${ref.x}/${ref.n} at ${alpha}`).toBeCloseTo(want[0], 8);
        expect(w.high, `${ref.x}/${ref.n} at ${alpha}`).toBeCloseTo(want[1], 8);
      }
    }
  });

  it('the QC measures carry those Wilson bounds', async () => {
    const r = (await engine({ ...qcPlan(), bootstrap: { resamples: 100, seed: 1, cluster: 'patient' } }))(SMALL);
    const tile = r.slideQc!.products[0]!.levels[1]!;
    const blurSpec = tile.classes[1]!.specificity;
    const ref = R.refs.find((x) => x.x === 2 && x.n === 3);
    // 2 of 3 is in the blur test's table; here it is the blur specificity of the small case.
    expect(ref).toBeDefined();
    expect(blurSpec.wilson.low).toBeCloseTo(ref!.wilson95[0], 9);
    expect(blurSpec.wilson.high).toBeCloseTo(ref!.wilson95[1], 9);
  });
});
