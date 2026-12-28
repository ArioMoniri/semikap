/**
 * A locked HER2 study on an ordinal scale through the slide import (#288 E3):
 * the reference and the product's grades read on the plan's levels, the
 * results worked out by hand, and the e2e fixtures (the draft and the locked
 * study, and the page the results must show).
 *
 * Fixtures: tests/fixtures/pathology-her2 (made-up tables of HER2 grades on
 * the made-up Ki-67 slide list; see its README).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError, type PickedTable } from '../src/lib/pathology/eval/table';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import type { ScoringPlan } from '../src/lib/plan/scoring';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { expectedFiles, readLockedFile } from '../src/lib/results/reload';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-her2';
const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const text = (name: string) => readFileSync(`${DIR}/${name}`, 'utf8');
const picked = (name: string): PickedTable => ({ name, bytes: new TextEncoder().encode(text(name)) });
const RAW_IDS = [...text('slides.csv').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

const HER2: ScoringPlan = {
  marker: 'her2',
  antibody: { clone: '4B5' },
  platform: 'Automated stainer, laboratory protocol 4',
  tissue: 'Breast, invasive carcinoma, core biopsy',
  method: 'global',
  guideline: { id: 'asco-cap-her2', year: 2018 },
  scale: { kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' },
  primaryCutoff: 0,
  region: { source: 'whole-slide', label: null, annotationSha256: null },
};

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'HER2 in breast biopsies, local check',
      domain: 'pathology',
      intendedUse: 'Grade HER2 in invasive breast carcinoma biopsies as 0, 1+, 2+ or 3+.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring: HER2,
  };
}

async function joined(salt: string) {
  const p = plan();
  return joinSlideStudy(
    {
      manifest: await parseSlideManifest(picked('slides.csv'), salt, p.slideIds!),
      reference: await parseSlideReference(picked('reference.csv'), salt, HER2.scale),
      outputs: [await parseSlideScores(picked('product-a.csv'), salt, 'A', HER2.scale)],
    },
    p,
  );
}

describe('a locked HER2 study (#288 E3)', () => {
  it('reads the grades as level ranks and refuses a level off the scale, by row, without the value', async () => {
    const r = await parseSlideReference(picked('reference.csv'), E2E_SALT, HER2.scale);
    expect([...r.values.values()].map((v) => v.value)).toEqual([0, 1, 2, 3, 1, null, 0, 2]);
    const e = await parseSlideScores(picked('product-a-off-scale.csv'), E2E_SALT, 'A', HER2.scale).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(SlideImportError);
    expect((e as Error).message).toBe(
      'Score file: row 4: the score is not one of the plan’s levels. The levels are 0, 1+, 2+, 3+. Leave the cell empty when the product gave no output. Nothing from this file was kept.',
    );
    expect((e as Error).message).not.toContain('4+');
  });

  it('its results, worked out by hand from the tables', async () => {
    const s = await joined(E2E_SALT);
    const locked = await lockStudy(await createStudy(plan(), { ...ctx, id: 'study_her2' }), s.fingerprint!, ctx);
    const r = computeResults((await openResults(locked, ctx)).analysis, s.units, { slides: s.slides });
    // Seven slides with a reference grade (SL-0106 has none); SL-0108 (2+) has no product grade.
    expect(r.units).toMatchObject({ total: 8, noReference: 1, withReference: 7, positive: 5, negative: 2 });
    const p = r.scored!.products[0]!;
    const [at1, at3] = p.cutoffs;
    // 1+ or higher: SL-0102 (1+) graded 0, a miss; SL-0103, SL-0104, SL-0105 found; SL-0108 failed, a miss.
    // 0: SL-0101 graded 0, SL-0107 graded 1+.
    const itd = at1!.analyses[0]!;
    expect([itd.sensitivity.numerator, itd.sensitivity.denominator, itd.specificity.numerator, itd.specificity.denominator]).toEqual([3, 5, 1, 2]);
    expect([itd.overallAgreement.numerator, itd.overallAgreement.denominator]).toEqual([4, 7]);
    const ex = at1!.analyses[1]!;
    expect([ex.sensitivity.numerator, ex.sensitivity.denominator]).toEqual([3, 4]);
    // 3+: SL-0104 found; of the six below, SL-0108 failed and counts as 3+ under intention-to-diagnose.
    const three = at3!.analyses[0]!;
    expect([three.sensitivity.numerator, three.sensitivity.denominator, three.specificity.numerator, three.specificity.denominator]).toEqual([1, 1, 5, 6]);
    // Six slides with both grades: 0→0, 0→1+, 1+→0, 1+→2+, 2+→2+, 3+→3+.
    const o = p.ordinal!;
    expect(o.table).toEqual([
      [1, 1, 0, 0],
      [1, 0, 1, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ]);
    expect([o.exactAgreement.numerator, o.exactAgreement.denominator]).toEqual([3, 6]);
    expect(o.leftOut).toBe(1);
  });

  it('is the e2e fixture: the draft, the locked study and the page its results show (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    const s = await joined(E2E_SALT);
    const p = plan();
    const draft = await createStudy(p, { ...ctx, id: 'study_e2e_her2_draft' });
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_her2' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-her2-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, draft, locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    // The files load again on the locked levels.
    const v = locked.versions[0]!;
    const expected = expectedFiles(v.data, v.plan);
    for (const [e, n] of [
      [expected[0]!, 'slides.csv'],
      [expected[1]!, 'reference.csv'],
      [expected[2]!, 'product-a.csv'],
    ] as const) {
      const r = await readLockedFile(e, { name: n, bytes: new Uint8Array(readFileSync(`${DIR}/${n}`)) }, E2E_SALT, v.plan);
      expect(r.check, n).toEqual({ ok: true, note: null });
    }

    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    const block = page.scored[0]!;
    expect(block.sections.map((x) => [x.role, x.heading])).toEqual([
      ['primary', 'Primary: agreement at the 1+ cut-off (1+ or higher against 0)'],
      ['secondary', 'Secondary: agreement at the 3+ cut-off (3+ against 2+ or lower)'],
      ['secondary', 'Secondary: agreement over all levels (0, 1+, 2+, 3+)'],
    ]);
    const measures: Record<string, { label: string; value: string; interval: string; other: string | null; n: string; unit: string }> = {};
    for (const sec of block.sections) for (const a of sec.analyses) for (const m of a.measures) measures[m.id] = { label: m.label, ...m.shown };
    for (const [id, m] of Object.entries(measures)) for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(m[part], `${id} ${part}`).not.toBe('');
    const pinned = {
      verdict: page.verdict,
      endpoint: page.endpoint,
      scope: page.scope.replace(/ Plan version .*$/, ''),
      heading: block.heading,
      failures: block.failures,
      sections: block.sections.map((x) => ({ id: x.id, role: x.role, heading: x.heading, note: x.note, ...(x.table ? { table: x.table } : {}) })),
      measures,
    };
    const pinOut = 'e2e/fixtures/study-results/pathology-her2.json';
    const pinJson = `${JSON.stringify(pinned, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    expect(page.verdict.kind).toBe('no-target');
    expect(page.endpoint).toBe('Primary endpoint: sensitivity at the 1+ cut-off of Product A, intention-to-diagnose.');
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
  });
});
