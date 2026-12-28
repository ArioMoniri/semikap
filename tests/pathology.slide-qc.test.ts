/**
 * The blur test on the example slide (#288 E7): blurred copies of regions of
 * examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD via NCI IDC, CC BY
 * 4.0) made by the declared method of e2e/fixtures/qc-blur.ts, so the QC
 * reference's blur flags are known by construction, and a made-up QC
 * product's flags against them (tests/fixtures/pathology-qc/README.md).
 *
 * Pinned here: the source image; that every blurred tile is blurred and no
 * other tile is (a sharpness check of this test only: TAMIAS flags nothing);
 * each copy's SHA-256 in the slide list; the QC reference as the
 * construction; the counts worked by hand in the README; and the e2e
 * fixtures (the locked study with the e2e salt, and the page its results
 * show). Regenerate the e2e fixtures with UPDATE_E2E_FIXTURE=1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  QC_SIGMA,
  QC_SLIDES,
  QC_SOURCE,
  QC_TILE,
  QC_WINDOW,
  blurredSlide,
  crop,
  decode,
  exampleSection,
  gaussianKernel,
  laplacianVariance,
  sha256Hex,
} from '../e2e/fixtures/qc-blur';
import { parseQcFlags } from '../src/lib/pathology/eval/slide-qc';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { expectedFiles, joinLockedFiles, readLockedFile } from '../src/lib/results/reload';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-qc';
const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const text = (name: string) => readFileSync(`${DIR}/${name}`, 'utf8');
const picked = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(`${DIR}/${name}`)) });
const RAW_IDS = [...text('slides.csv').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

function qcStudyPlan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Tumour detection with a slide-QC product, local check',
      domain: 'pathology',
      intendedUse: 'Detect tumour on H&E resection slides; a QC product flags blurred or folded tissue.',
      population: { description: 'Made-up resections', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    slideQc: {
      products: [{ id: 'Q', name: 'QC product Q', version: '2.0' }],
      flagClasses: ['blur', 'fold'],
      unit: 'tile',
      tileSizePx: QC_TILE,
      reference: { description: 'blurred tiles known by construction (the fixture’s declared Gaussian blur)' },
      mainEndpoint: { primary: 'all-slides' },
    },
  };
}

describe('the blur test on the example slide (#288 E7)', () => {
  it('starts from the openly licensed example slide', () => {
    expect(sha256Hex(new Uint8Array(readFileSync(QC_SOURCE)))).toBe('1c9ab3217dfbb760918e9cbdfb4d77e47d732f05db0abcffa84e29f9e7b93dea');
    expect(text('README.md')).toContain('CC BY 4.0');
    const k = gaussianKernel(QC_SIGMA);
    expect(k.length).toBe(25);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 14);
  });

  it('blurs exactly the listed tiles: their sharpness falls below 5% of the original’s, every other tile stays within 20%', () => {
    for (const s of QC_SLIDES) {
      const blurred = decode(blurredSlide(s));
      const orig = crop(exampleSection(), s.offset, QC_WINDOW.w, QC_WINDOW.h);
      expect([blurred.width, blurred.height]).toEqual([QC_WINDOW.w, QC_WINDOW.h]);
      for (let cy = 0; cy < QC_WINDOW.h / QC_TILE; cy++)
        for (let cx = 0; cx < QC_WINDOW.w / QC_TILE; cx++) {
          const ratio = laplacianVariance(blurred, cx * QC_TILE, cy * QC_TILE, QC_TILE, QC_TILE) / laplacianVariance(orig, cx * QC_TILE, cy * QC_TILE, QC_TILE, QC_TILE);
          const isBlurred = s.blurred.some(([x, y]) => x === cx && y === cy);
          if (isBlurred) expect(ratio, `${s.slideId} ${cx},${cy}`).toBeLessThan(0.05);
          else expect(Math.abs(ratio - 1), `${s.slideId} ${cx},${cy}`).toBeLessThan(0.2);
        }
    }
  }, 60_000);

  it('lists each copy’s SHA-256 in the slide list, and the QC reference is the construction', () => {
    const rows = text('slides.csv').trim().split('\n').slice(1).map((l) => l.split(','));
    expect(rows.map((r) => r[0])).toEqual(QC_SLIDES.map((s) => s.slideId));
    for (const s of QC_SLIDES) expect(rows.find((r) => r[0] === s.slideId)![8], s.slideId).toBe(sha256Hex(blurredSlide(s)));
    const expected = ['slide_id,x,y,flag'];
    for (const s of QC_SLIDES)
      for (let cy = 0; cy < QC_WINDOW.h / QC_TILE; cy++)
        for (let cx = 0; cx < QC_WINDOW.w / QC_TILE; cx++) expected.push(`${s.slideId},${cx * QC_TILE},${cy * QC_TILE},${s.blurred.some(([x, y]) => x === cx && y === cy) ? 'blur' : ''}`);
    expect(text('qc-reference.csv')).toBe(`${expected.join('\n')}\n`);
  }, 60_000);

  it('gives the counts worked by hand in the README, and is the e2e fixture: the locked study and the page', async () => {
    const p = qcStudyPlan();
    expect(validatePlan(p)).toEqual([]);
    const qc = p.slideQc!;
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), E2E_SALT, p.slideIds!),
        reference: await parseSlideReference(picked('reference.csv'), E2E_SALT),
        outputs: [await parseSlideScores(picked('product-a.csv'), E2E_SALT, 'A')],
        qcReference: await parseQcFlags(picked('qc-reference.csv'), E2E_SALT, qc, null),
        qcOutputs: [await parseQcFlags(picked('qc-product-q.csv'), E2E_SALT, qc, 'Q')],
      },
      p,
    );
    expect(s.check.problems).toEqual([]);
    expect(s.check.notes).toEqual([]);
    const draft = await createStudy(p, { ...ctx, id: 'study_e2e_slide_qc_draft' });
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_slide_qc' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-qc-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, draft, locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    // The files load again, each by its role, and join into the same units.
    const v = locked.versions[0]!;
    const expected = expectedFiles(v.data, v.plan);
    expect(expected.map((e) => e.label)).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'QC reference', 'QC flags of QC product Q']);
    const names = ['slides.csv', 'reference.csv', 'product-a.csv', 'qc-reference.csv', 'qc-product-q.csv'];
    const read = new Map();
    for (const [i, e] of expected.entries()) {
      const f = await readLockedFile(e, picked(names[i]!), E2E_SALT, v.plan);
      expect(f.check, names[i]).toEqual({ ok: true, note: null });
      read.set(e.key, f.parsed);
    }
    const joined = joinLockedFiles(v.plan, v.data, read);
    expect('rows' in joined && joined.rows.units).toEqual(s.units);

    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const qr = results.slideQc!;
    const [slide, tile] = qr.products[0]!.levels;
    const n = (l: typeof tile, k: string | null, m: 'sensitivity' | 'specificity' | 'ppv') => {
      const x = l!.classes.find((c) => c.flagClass === k)![m];
      return `${x.numerator}/${x.denominator}`;
    };
    const table = (l: typeof tile) => [null, 'blur', 'fold'].map((k) => [n(l, k, 'sensitivity'), n(l, k, 'specificity'), n(l, k, 'ppv')]);
    expect([tile!.units, tile!.noOutput, tile!.clusters]).toEqual([105, 15, 7]);
    expect(table(tile)).toEqual([
      ['7/8', '95/97', '7/9'],
      ['7/8', '96/97', '7/8'],
      ['0/0', '104/105', '0/1'],
    ]);
    expect([slide!.units, slide!.noOutput, slide!.clusters]).toEqual([7, 1, 5]);
    expect(table(slide)).toEqual([
      ['4/4', '1/3', '4/6'],
      ['4/4', '2/3', '4/5'],
      ['0/0', '6/7', '0/1'],
    ]);
    expect(qr.mainEndpoint.flaggedSlides).toBe(4);
    const main = qr.mainEndpoint.views.map((x) => {
      const m = x.endpoint!.analyses[0]!.measure;
      return m.kind === 'proportion' ? `${m.numerator}/${m.denominator}` : m.kind;
    });
    expect(main).toEqual(['2/4', '1/1']);

    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    expect(page.slideQc).not.toBeNull();
    const pinOut = 'e2e/fixtures/study-results/pathology-qc.json';
    const pinJson = `${JSON.stringify({ slideQc: page.slideQc, verdict: page.verdict, endpoint: page.endpoint }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
  });
});
