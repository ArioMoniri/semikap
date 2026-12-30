/**
 * The review queue of a scored study (#288; UI test round 2, finding 1): the
 * misses and false alarms of each product at the plan's primary cut-off,
 * under its primary failure rule, plus the fixed control sample, with the same
 * rules as a yes/no study, so the queue holds exactly what the primary
 * analysis counts. On the e2e fixtures: E1's Ki-67 study (30 % cut-off), E3's
 * HER2 study (1+ cut-off) and E6's Ki-67 study with a locked region.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { parseScoredPositions, parseScoringRegion } from '../src/lib/pathology/eval/scored-positions';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import type { AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type Study, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import { buildReviewQueue, CONTROL_FRACTION, itemFacts } from '../src/lib/study/review-queue';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const fixture = (f: string) => JSON.parse(readFileSync(`e2e/fixtures/${f}`, 'utf8')) as { salt: string; locked: Study };

async function study(name: string, dir: string, extra: { region?: boolean } = {}, over: (p: AnalysisPlan) => AnalysisPlan = (p) => p) {
  const fx = fixture(name);
  const p = over(fx.locked.versions[0]!.plan);
  const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${dir}/${f}`)) });
  const sc = p.scoring!;
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(pick('slides.csv'), fx.salt, p.slideIds!),
      reference: await parseSlideReference(pick('reference.csv'), fx.salt, sc.scale),
      outputs: [await parseSlideScores(pick('product-a.csv'), fx.salt, 'A', sc.scale)],
      ...(extra.region
        ? {
            scoringRegion: await parseScoringRegion(pick('region.geojson'), fx.salt, sc.region),
            positions: [await parseScoredPositions(pick('reference-positions.geojson'), fx.salt, null), await parseScoredPositions(pick('product-a-positions.geojson'), fx.salt, 'A')],
          }
        : {}),
    },
    p,
  );
  expect(s.check.problems).toEqual([]);
  const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_q' }), s.fingerprint!, ctx);
  const opened = await openResults(locked, ctx);
  return { analysis: opened.analysis, units: s.units, results: computeResults(opened.analysis, s.units, { slides: s.slides }) };
}

describe('the review queue of a scored study', () => {
  for (const [title, name, dir, region] of [
    ['Ki-67 (30 % cut-off)', 'pathology-ki67-study.json', 'tests/fixtures/pathology-ki67', false],
    ['HER2 (1+ cut-off)', 'pathology-her2-study.json', 'tests/fixtures/pathology-her2', false],
    ['Ki-67 with a locked region', 'pathology-ki67-region-study.json', 'tests/fixtures/pathology-ki67-region', true],
  ] as const) {
    it(`${title}: the misses and false alarms the primary analysis counts at the primary cut-off, plus the controls`, async () => {
      const { analysis, units, results } = await study(name, dir, { region });
      const q = await buildReviewQueue(analysis, units);
      const t = results.scored!.products[0]!.cutoffs[0]!.analyses[0]!.table;
      const misses = q.items.filter((i) => i.kind === 'miss');
      const fas = q.items.filter((i) => i.kind === 'false-alarm');
      expect(misses).toHaveLength(t.upperLower);
      expect(fas).toHaveLength(t.lowerUpper);
      expect(q.counts.products).toEqual([{ productId: 'A', productIndex: 1, misses: t.upperLower, falseAlarms: t.lowerUpper, findingMisses: null, findingFalseAlarms: null }]);
      const concordant = t.upperUpper + t.lowerLower;
      expect(q.counts.concordant).toBe(concordant);
      expect(q.counts.controls).toBe(Math.ceil(CONTROL_FRACTION * concordant));
      expect(q.items.filter((i) => i.kind === 'control')).toHaveLength(q.counts.controls);
      expect(misses.length + fas.length).toBeGreaterThan(0);
    });
  }

  it('Ki-67, by hand: SL-0104 (31 %, product 29.5 %) and SL-0108 (no output) are misses, SL-0103 (28 %, product 33 %) a false alarm; the item names the cut-off', async () => {
    const { analysis, units } = await study('pathology-ki67-study.json', 'tests/fixtures/pathology-ki67');
    const q = await buildReviewQueue(analysis, units, { order: 'by-unit' });
    const errs = q.items.filter((i) => i.kind !== 'control');
    expect(errs.map((i) => [i.kind, i.noOutput, i.scoreText ?? null, i.cutoffText])).toEqual(
      expect.arrayContaining([
        ['miss', false, '29.5%', '30% (30% or more)'],
        ['miss', true, null, '30% (30% or more)'],
        ['false-alarm', false, '33%', '30% (30% or more)'],
      ]),
    );
    expect(errs).toHaveLength(3);
    const fa = errs.find((i) => i.kind === 'false-alarm')!;
    expect(itemFacts(q, fa, true)).toMatch(/ · False alarm: Product 1 · score 33%, cut-off 30% \(30% or more\)$/);
    expect(itemFacts(q, errs.find((i) => i.noOutput)!, true)).toMatch(/no output \(counted against it\)$/);
  });

  it('HER2: an ordinal score is shown as its level', async () => {
    const { analysis, units } = await study('pathology-her2-study.json', 'tests/fixtures/pathology-her2');
    const q = await buildReviewQueue(analysis, units);
    expect(q.items.filter((i) => i.kind === 'false-alarm').map((i) => [i.scoreText, i.cutoffText])).toEqual([['1+', '1+ (1+ or higher)']]);
  });

  it('with the region rule exclude-slide, the slide left out of the product’s results is not in its queue either', async () => {
    const { analysis, units, results } = await study('pathology-ki67-region-study.json', 'tests/fixtures/pathology-ki67-region', { region: true }, (p) => ({
      ...p,
      scoring: { ...p.scoring!, region: { ...p.scoring!.region, outside: { maxItems: 0, handling: 'exclude-slide' } } },
    }));
    const q = await buildReviewQueue(analysis, units);
    const out = results.scored!.regionCheck.sources[1]!.excludedFromResults;
    expect(out).toHaveLength(1);
    expect(q.items.some((i) => out.includes(i.unitId))).toBe(false);
    const t = results.scored!.products[0]!.cutoffs[0]!.analyses[0]!.table;
    expect(q.items.filter((i) => i.kind === 'false-alarm')).toHaveLength(t.lowerUpper);
  });
});
