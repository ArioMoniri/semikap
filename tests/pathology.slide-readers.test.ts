/**
 * A locked Ki-67 study with three readers through the slide import (#288 E4):
 * each reader's score file read on the plan's scale like a product's, with
 * pseudonymised slide ids; the results worked out by hand; and the e2e
 * fixtures (the locked study, and the readers section of the page).
 *
 * Fixtures: tests/fixtures/pathology-ki67 (slides, reference, Product A) and
 * tests/fixtures/pathology-ki67-readers (three made-up readers; see its README).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError } from '../src/lib/pathology/eval/table';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { expectedFiles, readLockedFile } from '../src/lib/results/reload';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const KI = 'tests/fixtures/pathology-ki67';
const RD = 'tests/fixtures/pathology-ki67-readers';
const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const pick = (dir: string, name: string, body?: string) => ({ name, bytes: body === undefined ? new Uint8Array(readFileSync(`${dir}/${name}`)) : new TextEncoder().encode(body) });
const RAW_IDS = [...readFileSync(`${KI}/slides.csv`, 'utf8').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);
const READERS = [
  { id: 'R1', name: 'Reader 1' },
  { id: 'R2', name: 'Reader 2' },
  { id: 'R3', name: 'Reader 3' },
];

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Ki-67 in breast biopsies, product and readers',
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
      readers: { readers: READERS, comparison: 'ccc' },
    },
  };
}

async function joined(readerFiles = ['reader-1.csv', 'reader-2.csv', 'reader-3.csv']) {
  const p = plan();
  const sc = p.scoring!.scale;
  return joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick(KI, 'slides.csv'), E2E_SALT, p.slideIds!),
      reference: await parseSlideReference(pick(KI, 'reference.csv'), E2E_SALT, sc),
      outputs: [await parseSlideScores(pick(KI, 'product-a.csv'), E2E_SALT, 'A', sc)],
      readerOutputs: await Promise.all(readerFiles.map((f, i) => parseSlideScores(pick(RD, f), E2E_SALT, READERS[i]!.id, sc, 'reader-output'))),
    },
    p,
  );
}

describe('a locked Ki-67 study with three readers (#288 E4)', () => {
  it('reads each reader’s file like a product’s, on the plan’s scale; a missing reader file or an off-scale score is refused', async () => {
    const s = await joined();
    expect(s.check.problems).toEqual([]);
    expect(s.units.every((u) => u.readerScores && Object.keys(u.readerScores).length === 3)).toBe(true);
    expect(s.fingerprint!.files.filter((f) => f.role === 'reader-output').map((f) => f.productId)).toEqual(['R1', 'R2', 'R3']);
    expect((await joined(['reader-1.csv', 'reader-2.csv'])).check.problems).toContain('Reader score file for Reader 3: the plan compares this reader; load the reader’s scores.');
    const e = await parseSlideScores(pick(RD, 'r.csv', 'slide_id,score\nSL-0101,140\n'), E2E_SALT, 'R1', plan().scoring!.scale, 'reader-output').then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(SlideImportError);
    expect((e as Error).message).toMatch(/^Reader score file: row 2: the score is outside the plan’s scale\./);
    expect((e as Error).message).not.toContain('140');
  });

  it('the comparison, worked out by hand on SL-0101 to SL-0105', async () => {
    const s = await joined();
    const locked = await lockStudy(await createStudy(plan(), { ...ctx, id: 'study_readers' }), s.fingerprint!, ctx);
    const r = computeResults((await openResults(locked, ctx)).analysis, s.units, { slides: s.slides });
    const [sens, spec] = r.scored!.readers!.comparisons;
    // At 30 % or more: SL-0104 (31 %) and SL-0105 (45 %). Product A finds SL-0105 only (1/2); Reader 1 and Reader 3
    // find both, Reader 2 (28 on SL-0104) one: mean 5/6, so −1/3. Below 30 %: Product A calls SL-0103 (33) high (2/3),
    // Reader 2 too (31), Readers 1 and 3 none: mean 8/9, so −2/9.
    expect(sens).toMatchObject({ measure: 'sensitivity', role: 'primary', n: 5, product: 0.5 });
    expect(sens!.difference).toBeCloseTo(0.5 - 5 / 6, 14);
    expect(spec!.difference).toBeCloseTo(2 / 3 - 8 / 9, 14);
    expect(sens!.readers.map((x) => x.value)).toEqual([1, 0.5, 1]);
  });

  it('is the e2e fixture: the locked study and the readers section of its page (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    const s = await joined();
    const p = plan();
    const draft = await createStudy(p, { ...ctx, id: 'study_e2e_ki67_readers_draft' });
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67_readers' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-ki67-readers-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, draft, locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    const v = locked.versions[0]!;
    const expected = expectedFiles(v.data, v.plan);
    expect(expected.map((e) => e.label)).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'Scores of Reader 1', 'Scores of Reader 2', 'Scores of Reader 3']);
    const files = [pick(KI, 'slides.csv'), pick(KI, 'reference.csv'), pick(KI, 'product-a.csv'), pick(RD, 'reader-1.csv'), pick(RD, 'reader-2.csv'), pick(RD, 'reader-3.csv')];
    for (const [i, e] of expected.entries()) expect((await readLockedFile(e, files[i]!, E2E_SALT, v.plan)).check, e.label).toEqual({ ok: true, note: null });

    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    const rd = page.readers!;
    for (const m of [...rd.comparisons.flatMap((c) => c.measures), ...rd.readers, rd.interReader]) for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(m.shown[part], `${m.id} ${part}`).not.toBe('');
    const pinOut = 'e2e/fixtures/study-results/pathology-ki67-readers.json';
    const pinJson = `${JSON.stringify({ verdict: page.verdict, readers: rd }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
    expect(pinJson.toLowerCase()).not.toMatch(/p-value|p =|p </);
  });
});
