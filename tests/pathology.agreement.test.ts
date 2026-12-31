/**
 * The agreement map (#287 PV7): for each slide of the Ki-67 cell study
 * (tests/fixtures/pathology-ki67-cells, made-up cells on real public images;
 * see its README), the map's Missed and False alarm findings are exactly the
 * misses and false alarms the locked result counts for that slide
 * (`findingOutcomes`, which the review queue reads), class-blind and class by
 * class. Its colours stay apart for red-green colour blindness.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCellPoints } from '../src/lib/pathology/eval/cell-points';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import type { PickedTable } from '../src/lib/pathology/eval/table';
import type { CellClassPlan } from '../src/lib/plan/cell-classes';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { findingOutcomes, slideMatchInput } from '../src/lib/results/detection';
import { AGREEMENT_LAYERS, agreementMap, matchSlide, notCountedText } from '../src/lib/pathology/agreement';
import { deltaE } from '../src/lib/overlays/cvd';

const DIR = 'tests/fixtures/pathology-ki67-cells';
const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const picked = (name: string): PickedTable => ({ name, bytes: new TextEncoder().encode(readFileSync(`${DIR}/${name}`, 'utf8')) });

const BLIND: CellClassPlan = {
  property: 'classification.name',
  values: { positive: ['Tumor: Positive', 'Positive'], negative: ['Tumor: Negative'], excluded: ['Stroma', 'Immune cells'] },
  matching: 'class-blind',
  index: 'positive-of-positive-and-negative',
  primary: 'index-agreement',
};

function plan(classes: CellClassPlan): AnalysisPlan {
  const p = draftPlan({
    title: 'Ki-67 nuclei, made-up check',
    domain: 'pathology',
    intendedUse: 'Mark Ki-67 positive and negative tumour nuclei.',
    population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
    products: [{ id: 'A', name: 'Product A', version: '2.0' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    endpoints: { primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [] },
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
}

async function units(p: AnalysisPlan, classes: CellClassPlan) {
  const s = joinSlideStudy(
    {
      manifest: await parseSlideManifest(picked('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(picked('reference.csv'), SALT),
      outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A')],
      cells: [await parseCellPoints(picked('reference-cells.geojson'), SALT, null, classes), await parseCellPoints(picked('product-a-cells.geojson'), SALT, 'A', classes)],
    },
    p,
  );
  return s.units;
}

const inPage = { makeWorker: () => null };

describe('the agreement map is the locked result’s own misses and false alarms', () => {
  for (const matching of ['class-blind', 'same-class'] as const) {
    it(`${matching}: on every slide, Missed and False alarm are the findings the result counts`, async () => {
      const classes = { ...BLIND, matching };
      const p = plan(classes);
      const us = await units(p, classes);
      const expected = findingOutcomes(p, us)![0]!.slides;
      let agreeTotal = 0;
      let seen = 0;
      for (const u of us) {
        const input = slideMatchInput(p, u, 'A', 'A');
        const want = expected.find((x) => x.unitId === u.unitId.normalize('NFC'));
        if (!want) {
          expect('reason' in input, u.unitId).toBe(true);
          continue;
        }
        if ('reason' in input) throw new Error(input.reason);
        const map = agreementMap(await matchSlide(input, inPage), input.refs, input.preds);
        expect(map.layers.missed.map((f) => f.id).sort(), u.unitId).toEqual([...want.missed].sort());
        expect(map.layers['false-alarm'].map((f) => f.id).sort(), u.unitId).toEqual([...want.falseAlarms].sort());
        // Agree: product findings, each matched to a reference finding the map does not call missed.
        for (const f of map.layers.agree) expect(f.product).not.toBe('reference');
        agreeTotal += map.layers.agree.length;
        seen++;
      }
      expect(seen).toBe(expected.length);
      expect(agreeTotal).toBeGreaterThan(0);
    });
  }

  it('the colon slide (SL-0509): every reference cell is drawn once, as Agree or Missed', async () => {
    const p = plan(BLIND);
    const us = await units(p, BLIND);
    const big = us.reduce((a, u) => ((u.reference.findings?.length ?? 0) > (a.reference.findings?.length ?? 0) ? u : a));
    const input = slideMatchInput(p, big, 'A', 'A');
    if ('reason' in input) throw new Error(input.reason);
    const o = await matchSlide(input, inPage);
    const map = agreementMap(o, input.refs, input.preds);
    expect(map.layers.agree.length + map.layers.missed.length + o.ignoredRefs.length).toBe(input.refs.length);
    // The numbers e2e/pathology-agreement.spec.ts reads off the slide's key.
    expect([input.refs.length, input.preds.length]).toEqual([170, 178]);
    expect([map.layers.agree.length, map.layers['false-alarm'].length, map.layers.missed.length]).toEqual([164, 9, 6]);
    expect(map.notCounted).toEqual({ duplicates: 2, belowThreshold: 3, ignored: 0, outside: 0 });
    // Below the operating point (score 0.1) and duplicates are left out, and the key says so.
    expect(map.notCounted.belowThreshold).toBeGreaterThan(0);
    expect(notCountedText(map.notCounted)).toMatch(/below the operating point/);
  });

  it('says why there is no map', async () => {
    const p = plan(BLIND);
    const us = await units(p, BLIND);
    expect(slideMatchInput({ ...p, thresholds: [] }, us[0]!, 'A', 'A')).toEqual({ reason: expect.stringMatching(/no operating point/) });
    expect(slideMatchInput({ ...p, detection: null }, us[0]!, 'A', 'A')).toEqual({ reason: expect.stringMatching(/counts no findings/) });
    expect(slideMatchInput(p, us[0]!, 'A', null)).toEqual({ reason: expect.stringMatching(/no findings/) });
  });
});

describe('the map’s look', () => {
  it('every two colours differ by ΔE ≥ 40 for normal vision, deuteranopia and protanopia', () => {
    const cs = AGREEMENT_LAYERS.map((l) => l.style.color);
    for (let i = 0; i < cs.length; i++)
      for (let j = i + 1; j < cs.length; j++)
        for (const v of ['normal', 'deuteranopia', 'protanopia'] as const) expect(deltaE(cs[i]!, cs[j]!, v), `${cs[i]} ${cs[j]} ${v}`).toBeGreaterThanOrEqual(40);
  });

  it('each kind has its own line and marker too', () => {
    expect(new Set(AGREEMENT_LAYERS.map((l) => l.style.lineDash)).size).toBe(3);
    expect(new Set(AGREEMENT_LAYERS.map((l) => l.style.marker)).size).toBe(3);
  });
});
