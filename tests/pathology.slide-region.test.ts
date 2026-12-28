/**
 * The e2e fixtures of a Ki-67 study with a locked scoring region (#288 E6):
 * the draft and the locked study with the e2e salt, and the page its results
 * show, with the "Scoring region" check above the scored results. Product A
 * scores two items outside the region on SL-0103 (see
 * tests/fixtures/pathology-ki67-region/README.md); regenerate with
 * UPDATE_E2E_FIXTURE=1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { parseScoredPositions, parseScoringRegion } from '../src/lib/pathology/eval/scored-positions';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { expectedFiles, readLockedFile } from '../src/lib/results/reload';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-ki67-region';
const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const read = (name: string) => new Uint8Array(readFileSync(`${DIR}/${name}`));
const picked = (name: string) => ({ name, bytes: read(name) });
const RAW_IDS = [...readFileSync(`${DIR}/slides.csv`, 'utf8').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Ki-67 in the invasive tumour, local check',
      domain: 'pathology',
      intendedUse: 'Score Ki-67 in the invasive tumour of breast carcinoma biopsies as the percent of positive tumour cells.',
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
      region: { source: 'annotated-region', label: 'Invasive tumour', annotationSha256: '970bc05a2f022c470e8f1620d6a3687771de94e522509ab6213cd384c0de881e' },
    },
  };
}

describe('a Ki-67 study with a locked scoring region (#288 E6)', () => {
  it('is the e2e fixture: the draft, the locked study, and the page with its region check', async () => {
    const p = plan();
    const sc = p.scoring!;
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(picked('slides.csv'), E2E_SALT, p.slideIds!),
        reference: await parseSlideReference(picked('reference.csv'), E2E_SALT, sc.scale),
        outputs: [await parseSlideScores(picked('product-a.csv'), E2E_SALT, 'A', sc.scale)],
        scoringRegion: await parseScoringRegion(picked('region.geojson'), E2E_SALT, sc.region),
        positions: [await parseScoredPositions(picked('reference-positions.geojson'), E2E_SALT, null), await parseScoredPositions(picked('product-a-positions.geojson'), E2E_SALT, 'A')],
      },
      p,
    );
    expect(s.check.problems).toEqual([]);
    const draft = await createStudy(p, { ...ctx, id: 'study_e2e_ki67_region_draft' });
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67_region' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-ki67-region-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, draft, locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    // The files load again: the page asks for each, by its role.
    const v = locked.versions[0]!;
    const expected = expectedFiles(v.data, v.plan);
    expect(expected.map((e) => e.label)).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'Scoring region', 'Reference positions', 'Positions of Product A']);
    const names = ['slides.csv', 'reference.csv', 'product-a.csv', 'region.geojson', 'reference-positions.geojson', 'product-a-positions.geojson'];
    for (const [i, e] of expected.entries()) expect((await readLockedFile(e, picked(names[i]!), E2E_SALT, v.plan)).check, names[i]).toEqual({ ok: true, note: null });

    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    const rc = page.regionCheck!;
    expect(rc.allInside).toBe(false);
    expect(rc.sources.map((x) => x.status)).toEqual(['inside', 'outside']);
    const pinOut = 'e2e/fixtures/study-results/pathology-ki67-region.json';
    const pinJson = `${JSON.stringify({ regionCheck: rc, verdict: page.verdict }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
  });
});
