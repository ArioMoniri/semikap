/**
 * The interval order is one rule everywhere (UI test round 2, finding 3): the
 * plan's primary interval first, the other beside it, as each page states.
 * - Scored results (E2–E4): the patient (or slide) bootstrap is primary, so it
 *   comes first in every block, the continuous scale's analytic intervals
 *   (Student t, Bland & Altman 1999, Fisher z, F-based) beside it.
 * - The slide-QC views (E7): both cards use the main study's primary
 *   interval, so "without the flagged slides" reads in the same order as
 *   "every slide", though fewer slides may leave one slide per patient.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseQcFlags } from '../src/lib/pathology/eval/slide-qc';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { resultsView } from '../src/lib/plan/gate';
import { createStudy, lockStudy, openResults, type Study, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const BOOT = /^95% CI .* \((patient|slide) bootstrap/;

async function page(fixture: string, dir: string, withQc = false) {
  const fx = JSON.parse(readFileSync(`e2e/fixtures/${fixture}`, 'utf8')) as { salt: string; locked: Study };
  const p = fx.locked.versions[0]!.plan;
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${dir}/${f}`)) });
  const scale = p.scoring?.scale ?? null;
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), fx.salt, p.slideIds!),
      reference: scale ? await parseSlideReference(pick('reference.csv'), fx.salt, scale) : await parseSlideReference(pick('reference.csv'), fx.salt),
      outputs: [await parseSlideScores(pick('product-a.csv'), fx.salt, 'A', scale)],
      ...(withQc
        ? { qcReference: await parseQcFlags(pick('qc-reference.csv'), fx.salt, p.slideQc!, null), qcOutputs: [await parseQcFlags(pick('qc-product-q.csv'), fx.salt, p.slideQc!, 'Q')] }
        : {}),
    },
    p,
  );
  const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_order' }), s.fingerprint!, ctx);
  const opened = await openResults(locked, ctx);
  const r = computeResults(opened.analysis, s.units, { slides: s.slides });
  return pageVersion(r, p, resultsView(opened.study).order[0]!, 1);
}

describe('the interval order', () => {
  it('Ki-67 (E2): every measure of every scored block, the continuous scale included, shows the bootstrap first', async () => {
    const pg = await page('pathology-ki67-study.json', 'tests/fixtures/pathology-ki67');
    const measures = pg.scored[0]!.sections.flatMap((x) => x.analyses.flatMap((a) => a.measures));
    expect(measures.length).toBeGreaterThan(10);
    for (const m of measures) expect(m.shown.interval, m.id).toMatch(BOOT);
    const bias = measures.find((m) => m.id === 'A:continuous:bias')!;
    expect(bias.shown.other).toMatch(/\(Student t, assumes independent slides\)$/);
    expect(pg.intervalNote).toMatch(/^Every interval on this block shows the patient bootstrap first/);
  });
  it('slide QC (E7): both views show the main study’s primary interval first', async () => {
    const pg = await page('pathology-qc-study.json', 'tests/fixtures/pathology-qc', true);
    const views = pg.slideQc!.main.views;
    const first = (s: string) => (/(patient|slide|exam) bootstrap/.test(s.split(' (')[1] ?? '') ? 'bootstrap' : 'other');
    expect(views.map((v) => first(v.measure!.shown.interval))).toEqual([first(views[0]!.measure!.shown.interval), first(views[0]!.measure!.shown.interval)]);
  });
});

describe('the 2 × 2 tables (UI test 2, finding 16)', () => {
  it('a cut-off’s table is reference down, product across, as the analysis counts it (the queue’s 2 misses, 1 false alarm and 4 concordant)', async () => {
    const pg = await page('pathology-ki67-study.json', 'tests/fixtures/pathology-ki67');
    const a = pg.scored[0]!.sections[0]!.analyses[0]!;
    expect(a.table).toEqual({
      caption: 'Slides by side of the 30% cut-off: reference down, product across',
      rows: ['30% or more', 'below 30%'],
      cols: ['30% or more', 'below 30%'],
      counts: [
        [1, 2],
        [1, 3],
      ],
    });
    expect(a.rule).not.toMatch(/Slides by reference and product/);
  });
});
