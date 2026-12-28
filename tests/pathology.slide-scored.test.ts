/**
 * The D2 slide import with scored endpoints (#288 E1): a continuous or an
 * ordinal reference and product outputs, each value read against the
 * plan's declared scale. A value off the scale refuses the file, by row,
 * with the scale in the message and never the value.
 *
 * Fixtures: tests/fixtures/pathology-ki67 (made-up tables of Ki-67 scores;
 * see its README). Ordinal files are written inline.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError, type PickedTable } from '../src/lib/pathology/eval/table';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import type { OrdinalScale, ScoringPlan } from '../src/lib/plan/scoring';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { expectedFiles, joinLockedFiles, readLockedFile } from '../src/lib/results/reload';
import { pageVersion } from '../src/lib/results/page';
import { resultsView } from '../src/lib/plan/gate';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-ki67';
const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };

const text = (name: string) => readFileSync(`${DIR}/${name}`, 'utf8');
const picked = (name: string, body?: string): PickedTable => ({ name, bytes: new TextEncoder().encode(body ?? text(name)) });
const RAW_IDS = [...text('slides.csv').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

const KI67: ScoringPlan = {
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
};
const HER2: OrdinalScale = { kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' as const };
const GRADE_GROUPS: OrdinalScale = { kind: 'ordinal', levels: ['1', '2', '3', '4', '5'], cutoffs: ['2'], weights: 'quadratic' as const };

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Ki-67 in breast biopsies, local check',
      domain: 'pathology',
      intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring: KI67,
  };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(SlideImportError);
  return (e as Error).message;
}

describe('continuous references and scores (Ki-67 %)', () => {
  it('reads the reference on the plan’s scale: numbers, a percent sign, an empty cell as no reference', async () => {
    const r = await parseSlideReference(picked('reference.csv'), SALT, KI67.scale);
    expect(r.scale).toEqual(KI67.scale);
    expect([...r.values.values()].map((v) => v.value)).toEqual([3, 12.5, 28, 31, 45, null, 5, 62]);
    expect(r.duplicates).toEqual([]);
  });

  it('reads a product’s scores on the same scale', async () => {
    const s = await parseSlideScores(picked('product-a.csv'), SALT, 'A', KI67.scale);
    expect([...s.values.values()].map((v) => v.value)).toEqual([4, 10, 33, 29.5, 51, 8, 6, null]);
    expect(s.scale).toEqual(KI67.scale);
  });

  it('refuses a score file with a value off the scale, by row, naming the scale and not the value', async () => {
    const m = await refusal(parseSlideScores(picked('product-a-out-of-scale.csv'), SALT, 'A', KI67.scale));
    expect(m).toBe(
      'Score file: row 4: the score is not a number on the plan’s scale; row 6: the score is outside the plan’s scale. The scale is the percent of positive tumour cells, a number from 0 to 100. Leave the cell empty when the product gave no output. Nothing from this file was kept.',
    );
    expect(m).not.toContain('140');
    expect(m).not.toContain('high');
  });

  it('refuses a reference below the scale, or given as a fraction outside it', async () => {
    const m = await refusal(parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,-1\nSL-0102,250\n'), SALT, KI67.scale));
    expect(m).toBe(
      'Reference file: rows 2 and 3: the reference is outside the plan’s scale. The scale is the percent of positive tumour cells, a number from 0 to 100. Leave the cell empty when a slide has no reference. Nothing from this file was kept.',
    );
  });

  it('an H-score runs from 0 to 300; a decimal comma is read in a semicolon file', async () => {
    const h = { kind: 'continuous' as const, measure: 'h-score' as const, min: 0, max: 300, cutoffs: [{ value: 100, equalGoes: 'upper' as const }], differences: { kind: 'absolute' as const, logOffset: null } };
    const r = await parseSlideReference(picked('r.csv', 'slide_id;reference\nSL-0101;210\nSL-0102;12,5\n'), SALT, h);
    expect([...r.values.values()].map((v) => v.value)).toEqual([210, 12.5]);
    const m = await refusal(parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,301\n'), SALT, h));
    expect(m).toContain('The scale is the H-score, a number from 0 to 300.');
    // A percent sign is not part of an H-score.
    await expect(parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,30%\n'), SALT, h)).rejects.toThrow(/not a number on the plan’s scale/);
  });

  it('without a scale the reference stays yes/no, as before: a Ki-67 % is refused', async () => {
    await expect(parseSlideReference(picked('reference.csv'), SALT)).rejects.toThrow('the reference is not 1 or 0');
    const r = await parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,1\nSL-0102,0\n'), SALT);
    expect('scale' in r).toBe(false);
    expect([...r.values.values()].map((v) => v.value)).toEqual([true, false]);
    // Scores without a scale are read as before: "10%" is not a finite number.
    await expect(parseSlideScores(picked('product-a.csv'), SALT, 'A')).rejects.toThrow('row 3: the score is not a finite number');
    const s = await parseSlideScores(picked('o.csv', 'slide_id,score\nSL-0101,0.4\n'), SALT, 'A');
    expect('scale' in s).toBe(false);
  });
});

describe('ordinal references and scores (HER2, Grade Group)', () => {
  it('reads HER2 levels as their rank, ignoring case and spaces', async () => {
    const r = await parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,0\nSL-0102,1+\nSL-0103,2 +\nSL-0104,3+\nSL-0105,\n'), SALT, HER2);
    expect([...r.values.values()].map((v) => v.value)).toEqual([0, 1, 2, 3, null]);
    const s = await parseSlideScores(picked('o.tsv', 'slide\tscore\nSL-0101\t1+\nSL-0102\t3+\n'), SALT, 'A', HER2);
    expect([...s.values.values()].map((v) => v.value)).toEqual([1, 3]);
  });

  it('refuses a level the plan does not have, naming the levels and not the value', async () => {
    const m = await refusal(parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,4+\nSL-0102,1+\nSL-0103,positive\n'), SALT, HER2));
    expect(m).toBe(
      'Reference file: rows 2 and 4: the reference is not one of the plan’s levels. The levels are 0, 1+, 2+, 3+. Leave the cell empty when a slide has no reference. Nothing from this file was kept.',
    );
    expect(m).not.toContain('4+');
    expect(m).not.toContain('positive');
  });

  it('reads Grade Groups 1 to 5; a 6 or a Gleason score is refused', async () => {
    const r = await parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,1\nSL-0102,5\n'), SALT, GRADE_GROUPS);
    expect([...r.values.values()].map((v) => v.value)).toEqual([0, 4]);
    const m = await refusal(parseSlideScores(picked('o.csv', 'slide_id,score\nSL-0101,6\nSL-0102,3+4\n'), SALT, 'A', GRADE_GROUPS));
    expect(m).toContain('rows 2 and 3: the score is not one of the plan’s levels. The levels are 1, 2, 3, 4, 5.');
  });
});

describe('joining a scored study', () => {
  async function join(p: AnalysisPlan = plan()) {
    const ids = p.slideIds!;
    return joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), SALT, ids),
        reference: await parseSlideReference(picked('reference.csv'), SALT, KI67.scale),
        outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A', KI67.scale)],
      },
      p,
    );
  }

  it('gives each unit its reference score, and counts only (scored, missing) before the lock', async () => {
    expect(validatePlan(plan())).toEqual([]);
    const s = await join();
    expect(s.check.problems).toEqual([]);
    expect(s.units).toHaveLength(8);
    expect(s.check.reference).toEqual({ positive: 0, negative: 0, missing: 1, scored: 7, rowsNotInSlideList: [], duplicateRows: [] });
    for (const u of s.units) expect(u.reference.positive).toBeNull();
    expect(s.units.map((u) => u.reference.score ?? null).sort((a, b) => (a ?? -1) - (b ?? -1))).toEqual([null, 3, 5, 12.5, 28, 31, 45, 62]);
    expect(s.check.products[0]).toMatchObject({ productId: 'A', slidesWithScore: 7, slidesWithoutOutput: 1 });
    // The fingerprint has the slide list with no slide hashes.
    expect(s.fingerprint!.slides).toEqual([]);
  });

  it('refuses files read on another scale than the plan’s, and a yes/no reference for a scored plan', async () => {
    const ids = plan().slideIds!;
    const manifest = await parseSlideManifest(picked('slides.csv'), SALT, ids);
    const other = { ...KI67.scale, cutoffs: [{ value: 30, equalGoes: 'upper' as const }] };
    const s = joinSlideStudy(
      {
        manifest,
        reference: await parseSlideReference(picked('reference.csv'), SALT, other),
        outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A', other)],
      },
      plan(),
    );
    expect(s.check.problems).toContain('Reference file: it was read on another scale than the plan’s. Read it again with the plan’s scale.');
    expect(s.check.problems).toContain('Score file for "A": it was read on another scale than the plan’s. Read it again with the plan’s scale.');
    expect(s.fingerprint).toBeNull();
    const binary = joinSlideStudy(
      { manifest, reference: await parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,1\n'), SALT), outputs: [] },
      plan(),
    );
    expect(binary.check.problems).toContain('Reference file: it was read on another scale than the plan’s. Read it again with the plan’s scale.');
  });

  it('a yes/no study joins as before: no score key on any reference', async () => {
    const p: AnalysisPlan = { ...plan(), thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }] };
    delete p.scoring;
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), SALT, p.slideIds!),
        reference: await parseSlideReference(picked('r.csv', 'slide_id,reference\nSL-0101,1\nSL-0102,0\n'), SALT),
        outputs: [],
      },
      p,
    );
    for (const u of s.units) expect('score' in u.reference).toBe(false);
    expect('scored' in s.check.reference).toBe(false);
  });
});

describe('a locked Ki-67 study', () => {
  async function lockedKi67() {
    const p = plan();
    const s = await (async () => {
      const ids = p.slideIds!;
      return joinSlideStudy(
        {
          manifest: await parseSlideManifest(picked('slides.csv'), SALT, ids),
          reference: await parseSlideReference(picked('reference.csv'), SALT, KI67.scale),
          outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A', KI67.scale)],
        },
        p,
      );
    })();
    return { joined: s, study: await lockStudy(await createStudy(p, { ...ctx, id: 'study_ki67' }), s.fingerprint!, ctx) };
  }

  it('locks, and loading the files again reads them on the locked scale; an off-scale file is refused with the reason', async () => {
    const { study } = await lockedKi67();
    const v = study.versions[0]!;
    expect(v.plan.scoring).toEqual(KI67);
    const expected = expectedFiles(v.data, v.plan);
    expect(expected.map((e) => e.label)).toEqual(['Slide list', 'Reference', 'Scores of Product A']);
    const bytes = (n: string) => ({ name: n, bytes: new Uint8Array(readFileSync(`${DIR}/${n}`)) });
    const bad = await readLockedFile(expected[2]!, bytes('product-a-out-of-scale.csv'), SALT, v.plan);
    expect(bad.check.ok).toBe(false);
    expect(!bad.check.ok && bad.check.message).toMatch(/^Scores of Product A: Score file: row 4: the score is not a number on the plan’s scale; row 6: the score is outside the plan’s scale\./);
    const files = new Map();
    for (const [e, n] of [
      [expected[0]!, 'slides.csv'],
      [expected[1]!, 'reference.csv'],
      [expected[2]!, 'product-a.csv'],
    ] as const) {
      const r = await readLockedFile(e, bytes(n), SALT, v.plan);
      expect(r.check, n).toEqual({ ok: true, note: null });
      files.set(e.key, r.parsed);
    }
    const joined = joinLockedFiles(v.plan, v.data, files);
    expect('rows' in joined && joined.rows.units.filter((u) => u.reference.score != null)).toHaveLength(7);
  });

  it('the results engine computes a continuous scored plan (E2); counts at the primary cut-off worked out by hand', async () => {
    const { study, joined } = await lockedKi67();
    const opened = await openResults(study, ctx);
    const r = computeResults(opened.analysis, joined.units, { slides: joined.slides });
    // Seven slides with a reference (SL-0106 has none); SL-0108 (reference 62 %) has no product score.
    expect(r.units).toMatchObject({ total: 8, noReference: 1, withReference: 7, positive: 3, negative: 4 });
    const p = r.scored!.products[0]!;
    const [at30, at5] = p.cutoffs;
    // 30 % or more: SL-0104 (31 %) 29.5 by the product, missed; SL-0105 (45 %) 51, found; SL-0108 failed, a miss.
    // Below 30 %: SL-0101, SL-0102 and SL-0107 below, SL-0103 (28 %) 33 by the product.
    const itd = at30!.analyses[0]!;
    expect([itd.sensitivity.numerator, itd.sensitivity.denominator, itd.specificity.numerator, itd.specificity.denominator]).toEqual([1, 3, 3, 4]);
    expect([itd.overallAgreement.numerator, itd.overallAgreement.denominator]).toEqual([4, 7]);
    const ex = at30!.analyses[1]!;
    expect([ex.sensitivity.numerator, ex.sensitivity.denominator, ex.overallAgreement.numerator, ex.overallAgreement.denominator]).toEqual([1, 2, 4, 6]);
    // Above 5 %: SL-0102 to SL-0105 above by both, SL-0108 failed; 5 % or less: SL-0101 (3 %) 4, SL-0107 (5 %) 6.
    const five = at5!.analyses[0]!;
    expect([five.sensitivity.numerator, five.sensitivity.denominator, five.specificity.numerator, five.specificity.denominator]).toEqual([4, 5, 1, 2]);
    // Six slides with both scores: differences 1, −2.5, 5, −1.5, 6, 1; bias 9 / 6.
    expect(p.continuous.n).toBe(6);
    expect(p.continuous.bias.estimate).toBeCloseTo(1.5, 14);
  });

  it('is the e2e fixture: the draft and the locked study with the e2e salt (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    const p = plan();
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), E2E_SALT, p.slideIds!),
        reference: await parseSlideReference(picked('reference.csv'), E2E_SALT, KI67.scale),
        outputs: [await parseSlideScores(picked('product-a.csv'), E2E_SALT, 'A', KI67.scale)],
      },
      p,
    );
    const draft = await createStudy(p, { ...ctx, id: 'study_e2e_ki67_draft' });
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-ki67-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, draft, locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    // Its results (#288 E2), as the results page shows them: the e2e test compares the screen with this.
    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    const blocks = page.scored;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.sections.map((x) => [x.role, x.heading])).toEqual([
      ['primary', 'Primary: agreement at the 30% cut-off (30% or more against below 30%)'],
      ['secondary', 'Secondary: agreement at the 5% cut-off (above 5% against 5% or less)'],
      ['secondary', 'Secondary: agreement on the continuous scale'],
    ]);
    const measures: Record<string, { label: string; value: string; interval: string; other: string | null; n: string; unit: string }> = {};
    for (const sec of blocks[0]!.sections) for (const a of sec.analyses) for (const m of a.measures) measures[m.id] = { label: m.label, ...m.shown };
    for (const [id, m] of Object.entries(measures)) for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(m[part], `${id} ${part}`).not.toBe('');
    const pinned = {
      verdict: page.verdict,
      endpoint: page.endpoint,
      heading: blocks[0]!.heading,
      failures: blocks[0]!.failures,
      sections: blocks[0]!.sections.map((x) => ({ id: x.id, role: x.role, heading: x.heading, note: x.note })),
      measures,
    };
    const pinOut = 'e2e/fixtures/study-results/pathology-ki67.json';
    const pinJson = `${JSON.stringify(pinned, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    expect(page.verdict.kind).toBe('no-target');
    expect(page.endpoint).toBe('Primary endpoint: sensitivity at the 30% cut-off of Product A, intention-to-diagnose.');
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
  });
});
