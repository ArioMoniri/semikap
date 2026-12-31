/**
 * The plan form's plan kinds (#258): each kind the form builds, from a new
 * draft and the boxes a department fills in, is a plan `validatePlan`
 * accepts, and gives the same plan (the same plan hash) as the fixtures the
 * e2e locks: Ki-67 (continuous), HER2 (ordinal), Ki-67 with readers, Ki-67
 * on an annotated region, cell classes, and slide QC.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import {
  cellDetection,
  readerList,
  scoringFor,
  slideQcFor,
  withDetection,
  withDomain,
  withProductAdded,
  withProductRemoved,
  withReaders,
  withScoring,
  withSlideQc,
} from '../src/lib/plan/plan-kinds';
import { guidelineChoices, guidelineScale, measureChoices } from '../src/lib/plan/scoring';

type Fixture = { draft?: { draft: AnalysisPlan }; study?: { versions: { plan: AnalysisPlan }[] } };
const fixture = (name: string) => JSON.parse(readFileSync(`e2e/fixtures/${name}.json`, 'utf8')) as Fixture;
const draftOf = (name: string) => fixture(name).draft!.draft;
const asDraft = (p: AnalysisPlan): AnalysisPlan => ({ ...p, appVersion: null, statsVersion: null, dataSha256: null });

/** What "Start a plan for pathology slides" makes, with the text boxes filled in as the fixture has them. */
function started(like: AnalysisPlan): AnalysisPlan {
  const p = draftPlan({ title: '', domain: 'radiology', intendedUse: '', population: { description: '', sites: [] }, products: [], productUnderTest: 'A' });
  let q = withDomain(p, 'pathology');
  q = withProductAdded(q);
  return {
    ...q,
    title: like.title,
    intendedUse: like.intendedUse,
    population: structuredClone(like.population),
    products: q.products.map((x, i) => ({ ...x, name: like.products[i]!.name, version: like.products[i]!.version })),
  };
}

const KI67_BOXES = { antibody: { clone: 'MIB-1' }, platform: 'Automated stainer, laboratory protocol 4', tissue: 'Breast, invasive carcinoma, core biopsy', method: 'global' as const };

describe('plan kinds the form builds', () => {
  it('a new pathology draft: slide level, slide id and display rules, one product A', () => {
    const p = started(draftOf('pathology-ki67-study'));
    expect(p).toMatchObject({ domain: 'pathology', unitLevel: 'slide', productUnderTest: 'A', slideIds: { patientIdScope: 'global', slidesWithoutPatient: 'refuse' }, slideDisplay: { colourProfile: 'not-applied' } });
    expect(validatePlan(p)).toEqual(['thresholds: product "A" needs a threshold']);
    expect(withDomain(p, 'radiology')).toMatchObject({ domain: 'radiology', unitLevel: 'exam', slideIds: null, slideDisplay: null, products: p.products });
  });

  it('scored, continuous: Ki-67 with the IKWG 2021 cut-offs, 30% primary, is the e2e fixture plan', async () => {
    const want = draftOf('pathology-ki67-study');
    const p = withScoring(started(want), scoringFor('ki67', KI67_BOXES));
    expect(validatePlan(p)).toEqual([]);
    expect(p).toEqual(want);
    expect(await planSha256(p)).toBe(await planSha256(want));
  });

  it('scored, ordinal: HER2 ASCO/CAP 2018, cut-offs 1+ and 3+, is the e2e fixture plan', async () => {
    const want = draftOf('pathology-her2-study');
    const s = scoringFor('her2', { ...KI67_BOXES, antibody: { clone: '4B5' } });
    const scale = guidelineScale('asco-cap-her2', 2018)!;
    expect(scale).toEqual({ kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '2+', '3+'], weights: 'quadratic' });
    const p = withScoring(started(want), { ...s, guideline: { id: 'asco-cap-her2', year: 2018 }, scale: { ...scale, cutoffs: ['1+', '3+'] } as typeof scale, primaryCutoff: 0 });
    expect(validatePlan(p)).toEqual([]);
    expect(await planSha256(p)).toBe(await planSha256(want));
  });

  it('readers: three readers compared by Lin’s CCC is the readers fixture plan', async () => {
    const want = draftOf('pathology-ki67-readers-study');
    const p = withScoring(started(want), withReaders(scoringFor('ki67', KI67_BOXES), readerList(3), 'ccc'));
    expect(validatePlan(p)).toEqual([]);
    expect(await planSha256(p)).toBe(await planSha256(want));
    // An ordinal scale is compared by weighted kappa; no readers leaves the key out.
    expect(withReaders(scoringFor('her2'), readerList(2), 'ccc').readers!.comparison).toBe('weighted-kappa');
    expect('readers' in withReaders(scoringFor('ki67'), null)).toBe(false);
  });

  it('an annotated scoring region: its label and the annotation file’s SHA-256', async () => {
    const want = draftOf('pathology-ki67-region-study');
    const s = scoringFor('ki67', KI67_BOXES);
    const p = withScoring(started(want), { ...s, region: { source: 'annotated-region', label: 'Invasive tumour', annotationSha256: want.scoring!.region.annotationSha256 } });
    expect(await planSha256(p)).toBe(await planSha256(want));
  });

  it('cell detection with classes: the cells fixture plan once the boxes are filled in', async () => {
    const want = asDraft(fixture('pathology-ki67-cells-study').study!.versions[0]!.plan);
    const base = started(want);
    const on = cellDetection();
    const p: AnalysisPlan = withDetection(
      { ...base, thresholds: [{ productId: 'A', threshold: 0.2, positiveWhen: 'score>=threshold' }] },
      {
        matching: { ...on.matching, mpp: { x: 4, y: 4, source: 'file' } },
        detection: { ...on.detection, cellClasses: { ...on.detection.cellClasses!, values: { positive: ['Tumor: Positive', 'Positive'], negative: ['Tumor: Negative'], excluded: ['Stroma', 'Immune cells'] } } },
      },
    );
    expect(validatePlan(p)).toEqual([]);
    expect(await planSha256(p)).toBe(await planSha256(want));
    expect(withDetection(p, null)).toMatchObject({ matching: null, detection: null });
  });

  it('slide QC: one QC product flagging blur and fold on 256-pixel tiles is the QC fixture plan', async () => {
    const want = draftOf('pathology-qc-study');
    const base = { ...started(want), thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' as const }] };
    const qc = slideQcFor(base);
    expect(qc.products[0]!.id).toBe('Q');
    const p = withSlideQc(base, {
      ...qc,
      products: [{ id: 'Q', name: 'QC product Q', version: '2.0' }],
      flagClasses: ['blur', 'fold'],
      unit: 'tile',
      tileSizePx: 256,
      reference: { description: want.slideQc!.reference.description },
    });
    expect(validatePlan(p)).toEqual([]);
    expect(await planSha256(p)).toBe(await planSha256(want));
    expect('slideQc' in withSlideQc(p, null)).toBe(false);
  });

  it('a scored plan clears what it cannot be locked with; back to yes/no leaves the scoring key out', () => {
    const yesNo: AnalysisPlan = {
      ...started(draftOf('pathology-ki67-study')),
      thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
      aggregation: { to: 'patient', rule: 'max' },
      endpoints: { primary: { id: 'primary', metric: 'auc', productId: 'A', target: 0.8 }, secondary: [{ id: 'auc', metric: 'auc', productId: 'A', target: null }] },
    };
    const s = withScoring(yesNo, scoringFor('ki67', KI67_BOXES));
    expect(s).toMatchObject({ thresholds: [], aggregation: null, matching: null, detection: null, vendorPairs: [], subgroup: null, caseMix: null });
    expect(s.endpoints).toEqual({ primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [] });
    expect(validatePlan(s)).toEqual([]);
    expect('scoring' in withScoring(s, null)).toBe(false);
  });

  it('products: added under the next free letter, removed with what measured them', () => {
    const p = withProductAdded(started(draftOf('pathology-ki67-study')));
    expect(p.products.map((x) => [x.id, x.name])).toEqual([['A', 'Product A'], ['B', 'Product B']]);
    const q = withProductRemoved({ ...p, productUnderTest: 'B', endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, productId: 'B' } } }, 'B');
    expect(q.products.map((x) => x.id)).toEqual(['A']);
    expect(q.productUnderTest).toBe('A');
    expect(q.endpoints.primary.productId).toBe('A');
    // The last product stays.
    expect(withProductRemoved(q, 'A')).toBe(q);
  });

  it('the form’s choices come from the scoring tables', () => {
    expect(measureChoices('ki67').map((m) => m.value)).toEqual(['percent-positive-cells', 'h-score']);
    expect(measureChoices('pd-l1').map((m) => m.value)).toEqual(['percent-positive-cells', 'h-score', 'tps', 'cps']);
    expect(guidelineChoices('her2').map((g) => g.label)).toEqual(['ASCO/CAP 2018', 'ASCO/CAP 2023 update (HER2-low and ultralow)']);
    expect(guidelineChoices('other')).toEqual([]);
    expect(guidelineScale('asco-cap-er-pr', 2020, 'ordinal')).toEqual({ kind: 'ordinal', levels: ['negative', 'low positive', 'positive'], cutoffs: ['low positive', 'positive'], weights: 'quadratic' });
    for (const m of ['ki67', 'er', 'pr', 'her2', 'pd-l1', 'gleason', 'lymph-node', 'other'] as const) {
      const s = scoringFor(m, { antibody: { clone: 'x' }, platform: 'p', tissue: 't', method: 'global' });
      const p = withScoring(started(draftOf('pathology-ki67-study')), s);
      expect(validatePlan(p), m).toEqual([]);
    }
  });
});
