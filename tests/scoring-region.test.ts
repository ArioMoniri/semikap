/**
 * Did scoring stay inside the locked scoring region? (#288 E6)
 *
 * - The geometry is the matcher's `pointPolygonDistance` (no second copy):
 *   edge cases pinned here by hand, a point on the boundary, a vertex, a hole,
 *   a MultiPolygon and µm against pixels.
 * - The scoring region file and the positions files: GeoJSON read through
 *   the shared reader, one file for the whole study, each feature naming its
 *   slide.
 * - The check on a locked Ki-67 study with an annotated region
 *   (tests/fixtures/pathology-ki67-region, made-up; see its README): Product A
 *   scores two items outside the region on SL-0103, every other item of every
 *   source is inside; counts and distances worked out by hand next to them.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pointPolygonDistance } from '../src/lib/geometry/match';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { parseScoredPositions, parseScoringRegion } from '../src/lib/pathology/eval/scored-positions';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError, type PickedTable } from '../src/lib/pathology/eval/table';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { scoringWords, type ScoringPlan, type ScoringRegion } from '../src/lib/plan/scoring';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-ki67-region';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const bytes = (name: string) => new Uint8Array(readFileSync(`${DIR}/${name}`));
const picked = (name: string, body?: string): PickedTable => ({ name, bytes: body === undefined ? bytes(name) : new TextEncoder().encode(body) });
const REGION_SHA = '970bc05a2f022c470e8f1620d6a3687771de94e522509ab6213cd384c0de881e';

const sq = (x0: number, y0: number, x1: number, y1: number) => new Float32Array([x0, y0, x1, y0, x1, y1, x0, y1]);

describe('the geometry: the matcher’s point-to-polygon distance', () => {
  const square = [sq(0, 0, 10, 10)];
  it('a point inside is at 0; on an edge or a vertex at 0 (inside); outside at its distance to the nearest edge', () => {
    expect(pointPolygonDistance(5, 5, square)).toBe(0);
    expect(pointPolygonDistance(10, 5, square)).toBe(0);
    expect(pointPolygonDistance(0, 5, square)).toBe(0);
    expect(pointPolygonDistance(10, 10, square)).toBe(0);
    expect(pointPolygonDistance(13, 14, square)).toBeCloseTo(5, 6);
  });
  it('a point in a hole is outside, at its distance to the hole’s edge', () => {
    const holed = [sq(0, 0, 10, 10), sq(4, 4, 6, 6)];
    expect(pointPolygonDistance(5, 5, holed)).toBeCloseTo(1, 6);
    expect(pointPolygonDistance(2, 2, holed)).toBe(0);
    expect(pointPolygonDistance(4, 5, holed)).toBe(0);
  });
  it('µm against pixels: x and y scale by their own µm per pixel', () => {
    expect(pointPolygonDistance(13, 5, square, 0.25, 0.5)).toBeCloseTo(0.75, 6);
    expect(pointPolygonDistance(5, 13, square, 0.25, 0.5)).toBeCloseTo(1.5, 6);
    expect(pointPolygonDistance(13, 5, square)).toBeCloseTo(3, 6);
  });
});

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
  region: { source: 'annotated-region', label: 'Invasive tumour', annotationSha256: REGION_SHA },
};

function plan(region: ScoringRegion = KI67.region): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Ki-67 in the invasive tumour, local check',
      domain: 'pathology',
      intendedUse: 'Score Ki-67 in the invasive tumour of breast carcinoma biopsies.',
      population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring: { ...KI67, region },
  };
}

async function study(p: AnalysisPlan, opts: { region?: boolean; productPositions?: boolean; referencePositions?: boolean } = {}) {
  const sc = p.scoring!;
  return joinSlideStudy(
    {
      manifest: await parseSlideManifest(picked('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(picked('reference.csv'), SALT, sc.scale),
      outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A', sc.scale)],
      scoringRegion: opts.region === false || sc.region.source === 'whole-slide' ? null : await parseScoringRegion(picked('region.geojson'), SALT, sc.region),
      positions: [
        ...(opts.referencePositions === false ? [] : [await parseScoredPositions(picked('reference-positions.geojson'), SALT, null)]),
        ...(opts.productPositions === false ? [] : [await parseScoredPositions(picked('product-a-positions.geojson'), SALT, 'A')]),
      ],
    },
    p,
  );
}

async function results(p: AnalysisPlan, opts: Parameters<typeof study>[1] = {}) {
  const s = await study(p, opts);
  expect(s.check.problems).toEqual([]);
  const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e6' }), s.fingerprint!, ctx);
  return { s, r: computeResults((await openResults(locked, ctx)).analysis, s.units, { slides: s.slides }) };
}

const keyOf = async (id: string) => (await parseSlideManifest(picked('slides.csv'), SALT, plan().slideIds!)).slides.find((x) => x.row === Number(id.slice(-1)) + 1)!.slideKey;

describe('the scoring region file and the positions files', () => {
  it('reads the region of the plan’s label per slide (a MultiPolygon is one region of several parts); other classes are counted, not used', async () => {
    const r = await parseScoringRegion(picked('region.geojson'), SALT, KI67.region);
    expect(r.file.bytesSha256).toBe(REGION_SHA);
    expect(r.regions.size).toBe(8);
    expect(r.otherFeatures).toBe(1);
    expect(r.regions.get(await keyOf('SL-0103'))!.length).toBe(2);
    expect(r.regions.get(await keyOf('SL-0102'))![0]!.rings.length).toBe(2);
    expect([...r.regions.keys()].some((k) => k.includes('SL-'))).toBe(false);
  });
  it('reads positions as one point per item: a point, or the centre of a shape’s box', async () => {
    const body = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [10, 20] }, properties: { slide_id: 'SL-0101' } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]]] }, properties: { slide_id: 'SL-0101' } },
      ],
    });
    const p = await parseScoredPositions(picked('p.geojson', body), SALT, 'A');
    expect(p.positions.get(await keyOf('SL-0101'))).toEqual([
      { kind: 'point', x: 10, y: 20 },
      { kind: 'point', x: 2, y: 1 },
    ]);
    expect(p.file).toMatchObject({ role: 'output-positions', productId: 'A', format: 'json' });
  });
  it('refuses a feature with no slide, a slide id that looks like an accession number, a point as a region and a file that is not GeoJSON, without the values', async () => {
    const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });
    const pt = { type: 'Point', coordinates: [1, 1] };
    const refusal = (p: Promise<unknown>) =>
      p.then(
        () => '',
        (e: unknown) => {
          expect(e).toBeInstanceOf(SlideImportError);
          return (e as Error).message;
        },
      );
    expect(await refusal(parseScoredPositions(picked('p.geojson', fc([{ type: 'Feature', geometry: pt, properties: {} }])), SALT, 'A'))).toBe(
      'Positions file: feature 1 names no slide. Give each feature its slide in properties.slide_id. Nothing from this file was kept.',
    );
    const acc = await refusal(parseScoredPositions(picked('p.geojson', fc([{ type: 'Feature', geometry: pt, properties: { slide_id: 'S24-012345 A1' } }])), SALT, 'A'));
    expect(acc).toMatch(/^Positions file: the slide id of feature 1: this looks like/);
    expect(acc).not.toContain('S24');
    expect(
      await refusal(
        parseScoringRegion(picked('r.geojson', fc([{ type: 'Feature', geometry: pt, properties: { slide_id: 'SL-0101', classification: { name: 'Invasive tumour' } } }])), SALT, KI67.region),
      ),
    ).toBe('Scoring region file: feature 1 of the region “Invasive tumour” is a point, not an area. Nothing from this file was kept.');
    expect(await refusal(parseScoredPositions(picked('p.geojson', '{"a": 1}'), SALT, 'A'))).toBe('Positions file: the file is not a GeoJSON FeatureCollection. Export it again as GeoJSON.');
  });
  it('the join needs the locked region file when the plan scores an annotated region, and refuses another one', async () => {
    expect((await study(plan(), { region: false })).check.problems).toContain('Scoring region file: the plan scores an annotated region; load the annotation file it locks.');
    const other = plan({ ...KI67.region, annotationSha256: 'e'.repeat(64) });
    expect((await study(other)).check.problems).toContain('Scoring region file: it is not the annotation file the plan locks (its SHA-256 differs).');
    const s = await study(plan());
    expect(s.check.problems).toEqual([]);
    expect(s.fingerprint!.files.map((f) => f.role)).toEqual(expect.arrayContaining(['scoring-region', 'reference-positions', 'output-positions']));
  });
});

describe('the region check in the results (#288 E6)', () => {
  it('per slide and per source: items, inside, the largest distance outside in µm, and the slides that break the rule', async () => {
    const { r } = await results(plan());
    const c = r.scored!.regionCheck;
    expect(c).toMatchObject({ region: 'annotated-region', label: 'Invasive tumour', rule: { maxItems: 0, handling: 'report' }, ruleStated: false, slides: 8 });
    expect(c.sources.map((x) => [x.name, x.positions, x.breaking])).toEqual([
      ['Reference', 'given', 0],
      ['Product A', 'given', 1],
    ]);
    const a = c.sources[1]!;
    const by = new Map(a.slides.map((x) => [x.slideKey, x]));
    // SL-0103: two squares; (500,500), (1000,500) on an edge and (2500,500) inside; (1500,500) is 500 px from both
    // squares (125 µm at 0.25 µm/px) and (3200,500) is 200 px (50 µm) from the second.
    expect(by.get(await keyOf('SL-0103'))).toEqual({
      slideKey: await keyOf('SL-0103'),
      region: 'drawn',
      items: 5,
      inside: 3,
      outside: 2,
      shareInside: 0.6,
      maxDistanceOutside: 125,
      distanceUnit: 'um',
      breaksRule: true,
    });
    // SL-0101 (a point on the boundary), SL-0102 (around the hole), SL-0104 (a triangle): all inside.
    for (const id of ['SL-0101', 'SL-0102', 'SL-0104']) expect(by.get(await keyOf(id))).toMatchObject({ outside: 0, shareInside: 1, maxDistanceOutside: null, breaksRule: false });
    // SL-0108 has no µm per pixel in the slide list: its distances would be in pixels.
    expect(by.get(await keyOf('SL-0108'))!.distanceUnit).toBe('px');
    expect(a.excludedFromResults).toEqual([]);
  });

  it('a reported check: the primary endpoint is computed as planned on every slide', async () => {
    const withCheck = (await results(plan())).r;
    const without = (await results(plan(), { productPositions: false, referencePositions: false })).r;
    expect(withCheck.endpoints).toEqual(without.endpoints);
    expect(withCheck.scored!.products).toEqual(without.scored!.products);
  });

  it('a product with no positions file is not checked, and says so; it is never a pass', async () => {
    const { r } = await results(plan(), { productPositions: false });
    const a = r.scored!.regionCheck.sources.find((x) => x.name === 'Product A')!;
    expect(a).toMatchObject({ positions: 'none', slides: [], breaking: 0 });
  });

  it('the plan’s rule: more items allowed, or a breaking slide left out of that product’s results', async () => {
    const lenient = (await results(plan({ ...KI67.region, outside: { maxItems: 2, handling: 'report' } }))).r;
    expect(lenient.scored!.regionCheck.sources[1]!.breaking).toBe(0);
    const strict = (await results(plan({ ...KI67.region, outside: { maxItems: 0, handling: 'exclude-slide' } }))).r;
    const src = strict.scored!.regionCheck.sources[1]!;
    expect(src.excludedFromResults).toEqual([await keyOf('SL-0103')]);
    // SL-0103 (reference 28 %) leaves Product A's tables: 7 slides with a reference become 6.
    expect(strict.scored!.products[0]!.cutoffs[0]!.analyses[0]!.table.units).toBe(6);
    expect(strict.scored!.regionCheck.sources[0]!.excludedFromResults).toEqual([]);
  });

  it('exclude-slide also takes the slide out of the PPV and NPV at declared prevalences (#288 E10): they come from the same 2 × 2', async () => {
    const prevalences = [{ label: 'screening', value: 0.1, source: 'Made-up registry figure' }];
    const strictPlan = { ...plan({ ...KI67.region, outside: { maxItems: 0, handling: 'exclude-slide' } }), prevalences };
    const { r } = await results(strictPlan);
    const [itd] = r.scored!.products[0]!.cutoffs[0]!.analyses;
    const pv = itd!.predictive!;
    // SL-0103 (reference 28 %, product 33 %: a false call at 30 %) is left out: 6 slides, 3 at 30 % or more by the reference.
    expect(pv.table).toEqual({ tp: 1, fn: 2, fp: 0, tn: 3 });
    expect([pv.sensitivity.numerator, pv.sensitivity.denominator, pv.specificity.numerator, pv.specificity.denominator]).toEqual([1, 3, 3, 3]);
    expect([pv.studyPrevalence.numerator, pv.studyPrevalence.denominator]).toEqual([3, 6]);
    // The same numbers as a study without SL-0103 at all, under the report rule.
    const s = await study({ ...plan(), prevalences });
    const key = await keyOf('SL-0103');
    const locked = await lockStudy(await createStudy({ ...plan(), prevalences }, { ...ctx, id: 'study_e6_b' }), s.fingerprint!, ctx);
    const without = computeResults((await openResults(locked, ctx)).analysis, s.units.filter((u) => u.unitId !== key), { slides: s.slides });
    const pw = without.scored!.products[0]!.cutoffs[0]!.analyses[0]!.predictive!;
    expect(pv.declared).toEqual(pw.declared);
    expect(pv.ppv.estimate).toBe(pw.ppv.estimate);
    // Under the report rule nothing is left out: 7 slides.
    const reported = (await results({ ...plan(), prevalences })).r;
    expect(reported.scored!.products[0]!.cutoffs[0]!.analyses[0]!.predictive!.table).toEqual({ tp: 1, fn: 2, fp: 1, tn: 3 });
  });

  it('a plan that scores the whole slide has no region to check', async () => {
    const whole = plan({ source: 'whole-slide', label: null, annotationSha256: null });
    const { r } = await results(whole);
    expect(r.scored!.regionCheck).toMatchObject({ region: 'whole-slide', label: null });
    expect(r.scored!.regionCheck.sources.every((x) => x.slides.length === 0)).toBe(true);
  });
});

describe('the plan’s rule for scoring outside the region', () => {
  it('a plan that states none hashes as before; stating one changes the hash and is shown in words', async () => {
    const before = plan();
    const stated = plan({ ...KI67.region, outside: { maxItems: 0, handling: 'report' } });
    expect(validatePlan(stated)).toEqual([]);
    expect(await planSha256(stated)).not.toBe(await planSha256(before));
    expect('outside' in before.scoring!.region).toBe(false);
    const words = (r: ScoringRegion) => scoringWords({ ...KI67, region: r }).find((w) => w.label === 'Scoring outside the region')!.text;
    expect(words(KI67.region)).toBe('No scored item may lie outside the region on a slide; a slide past that is reported as a deviation, and the results are computed as planned (the default: the plan states no rule).');
    expect(words({ ...KI67.region, outside: { maxItems: 3, handling: 'exclude-slide' } })).toBe('At most 3 scored items may lie outside the region on a slide; a slide past that is left out of that product’s results.');
    expect(validatePlan(plan({ source: 'whole-slide', label: null, annotationSha256: null, outside: { maxItems: 0, handling: 'report' } }))).toContain(
      'scoring.region.outside: the whole slide has no region to score outside of; leave it out',
    );
    expect(validatePlan(plan({ ...KI67.region, outside: { maxItems: -1, handling: 'report' } })).some((m) => m.startsWith('scoring.region.outside.maxItems'))).toBe(true);
  });
});
