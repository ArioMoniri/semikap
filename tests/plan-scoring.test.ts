/**
 * Scored endpoints in the locked plan (#288 E1): continuous and ordinal
 * scales with their cut-offs, the locked scoring region, and the
 * immunostain fields (antibody clone, platform, tissue, global or hot-spot
 * scoring, and the guideline with its year, from a closed list).
 *
 * The guideline rules follow the guideline texts:
 * - HER2: ASCO/CAP 2018 (Wolff et al., J Clin Oncol 2018;36:2105), IHC 0,
 *   1+, 2+, 3+; the 2023 update (Wolff et al., J Clin Oncol 2023;41:3867)
 *   keeps those scores and separates HER2-low (1+, or 2+ without
 *   amplification) and, with it, the ultralow level within 0.
 * - ER/PR: ASCO/CAP 2020 (Allison et al., J Clin Oncol 2020;38:1346):
 *   positive at 1 % or more of tumour nuclei; 1 % to 10 % is reported as
 *   "ER low positive".
 * - Ki-67: IKWG 2021 (Nielsen et al., J Natl Cancer Inst 2021;113:808):
 *   5 % or less and 30 % or more, global scoring by the standardised method.
 * - Gleason: ISUP 2014 (Epstein et al., Am J Surg Pathol 2016;40:244), ISUP
 *   2019 (van Leenders et al., Am J Surg Pathol 2020;44:e87) and GUPS 2019
 *   (Epstein et al., Am J Surg Pathol 2021;45:e1): Grade Groups 1 to 5.
 * - Lymph nodes: AJCC Cancer Staging Manual, 8th edition (2017): isolated
 *   tumour cells (0.2 mm or less), micrometastasis (more than 0.2 mm to
 *   2 mm), macrometastasis (more than 2 mm).
 *
 * A binary plan has no `scoring` key, so it hashes as before: the locked
 * fixtures of D2 and S3 still verify byte for byte.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { preLockChecklist } from '../src/lib/plan/gate';
import { classifyChange, NewStudyRequiredError, planSha256 } from '../src/lib/plan/lock';
import { changeClassOfPath, draftPlan, planFieldPaths, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { scoringWords, type ScoringPlan } from '../src/lib/plan/scoring';
import { amendStudy, createStudy, lockStudy, verifyStudy, type Study, type StudyContext } from '../src/lib/plan/study';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const ctx: StudyContext = { actor: 'Dr P', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const REASON = 'The protocol names 25 % as the high cut-off for this cohort.';
const h = (c: string) => c.repeat(64);
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: h(c),
  contentSha256: h(c),
});
const DATA: DataFingerprint = buildDataFingerprint([file('slide-manifest', 'a'), file('reference', 'b'), file('output', 'c', 'A')], []);

function base(): AnalysisPlan {
  return draftPlan({
    title: 'Ki-67 in breast biopsies, local check',
    domain: 'pathology',
    intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
    population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
}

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

const HER2_ORDINAL = { kind: 'ordinal' as const, levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' as const };
const HER2: ScoringPlan = { ...KI67, marker: 'her2', antibody: { clone: 'clone-h' }, guideline: { id: 'asco-cap-her2', year: 2018 }, scale: HER2_ORDINAL, primaryCutoff: 1 };
const GLEASON: ScoringPlan = {
  ...KI67,
  marker: 'gleason',
  antibody: null,
  tissue: 'Prostate, needle biopsy',
  guideline: { id: 'isup-gleason', year: 2014 },
  scale: { kind: 'ordinal', levels: ['1', '2', '3', '4', '5'], cutoffs: ['2'], weights: 'quadratic' as const },
  primaryCutoff: 0,
};
const NODE: ScoringPlan = {
  ...KI67,
  marker: 'lymph-node',
  antibody: null,
  tissue: 'Axillary sentinel lymph node',
  guideline: { id: 'ajcc-8-lymph-node', year: 2017 },
  scale: { kind: 'ordinal', levels: ['negative', 'ITC', 'micrometastasis', 'macrometastasis'], cutoffs: ['micrometastasis', 'macrometastasis'], weights: 'quadratic' as const },
  primaryCutoff: 0,
};
const ER: ScoringPlan = {
  ...KI67,
  marker: 'er',
  antibody: { clone: 'clone-e' },
  guideline: { id: 'asco-cap-er-pr', year: 2020 },
  scale: {
    kind: 'continuous',
    measure: 'percent-positive-cells',
    min: 0,
    max: 100,
    cutoffs: [
      { value: 1, equalGoes: 'upper' },
      { value: 10, equalGoes: 'lower' },
    ],
    differences: { kind: 'absolute', logOffset: null },
  },
  primaryCutoff: 0,
};

const scored = (s: ScoringPlan, patch: Partial<AnalysisPlan> = {}): AnalysisPlan => ({ ...base(), scoring: s, ...patch });
const problems = (s: ScoringPlan, patch: Partial<AnalysisPlan> = {}) => validatePlan(scored(s, patch));
const scale = <T extends ScoringPlan['scale']>(s: ScoringPlan, patch: Partial<T>): ScoringPlan => ({ ...s, scale: { ...s.scale, ...patch } as ScoringPlan['scale'] });

describe('every guideline and scale in the closed list is accepted', () => {
  const ok: [string, ScoringPlan][] = [
    ['Ki-67, IKWG 2021, global, 5 % and 30 %', KI67],
    ['Ki-67, IKWG 2021, hot spot, 30 % only', { ...KI67, method: 'hotspot', scale: { ...KI67.scale, cutoffs: [{ value: 30, equalGoes: 'upper' }] } as ScoringPlan['scale'], primaryCutoff: 0 }],
    ['ER, ASCO/CAP 2020, 1 % and 10 % (ER low positive)', ER],
    ['PR, ASCO/CAP 2020, 1 %', { ...ER, marker: 'pr', scale: { ...ER.scale, cutoffs: [{ value: 1, equalGoes: 'upper' }] } as ScoringPlan['scale'] }],
    ['ER, ASCO/CAP 2020, as categories', { ...ER, scale: { kind: 'ordinal', levels: ['negative', 'low positive', 'positive'], cutoffs: ['low positive', 'positive'], weights: 'quadratic' as const } }],
    ['HER2, ASCO/CAP 2018, 0/1+/2+/3+', HER2],
    ['HER2, ASCO/CAP 2023 update, 0/1+/2+/3+', { ...HER2, guideline: { id: 'asco-cap-her2', year: 2023 } }],
    [
      'HER2, ASCO/CAP 2023 update, with ultralow (HER2-low and ultralow cut-offs)',
      { ...HER2, guideline: { id: 'asco-cap-her2', year: 2023 }, scale: { kind: 'ordinal', levels: ['0', 'ultralow', '1+', '2+', '3+'], cutoffs: ['ultralow', '1+', '3+'], weights: 'quadratic' as const }, primaryCutoff: 1 },
    ],
    ['Gleason, ISUP 2014, Grade Groups', GLEASON],
    ['Gleason, ISUP 2019, Grade Groups', { ...GLEASON, guideline: { id: 'isup-gleason', year: 2019 } }],
    ['Gleason, GUPS 2019, Grade Groups', { ...GLEASON, guideline: { id: 'gups-gleason', year: 2019 } }],
    ['lymph node, AJCC 8th edition categories', NODE],
    ['PD-L1 TPS, no guideline, 1 % and 50 %', { ...KI67, marker: 'pd-l1', antibody: { clone: 'clone-p' }, guideline: null, scale: { kind: 'continuous', measure: 'tps', min: 0, max: 100, cutoffs: [{ value: 1, equalGoes: 'upper' }, { value: 50, equalGoes: 'upper' }], differences: { kind: 'absolute' as const, logOffset: null } }, primaryCutoff: 1 }],
    ['PD-L1 CPS, no guideline, 10', { ...KI67, marker: 'pd-l1', antibody: { clone: 'clone-p' }, guideline: null, scale: { kind: 'continuous', measure: 'cps', min: 0, max: 100, cutoffs: [{ value: 10, equalGoes: 'upper' }], differences: { kind: 'absolute' as const, logOffset: null } }, primaryCutoff: 0 }],
    ['ER H-score, no guideline, 100', { ...ER, guideline: null, scale: { kind: 'continuous', measure: 'h-score', min: 0, max: 300, cutoffs: [{ value: 100, equalGoes: 'upper' }], differences: { kind: 'absolute' as const, logOffset: null } } }],
    ['an annotated scoring region', { ...KI67, region: { source: 'annotated-region', label: 'invasive tumour', annotationSha256: h('e') } }],
    ['another marker on its own ordinal scale', { ...KI67, marker: 'other', antibody: null, guideline: null, scale: { kind: 'ordinal', levels: ['low', 'high'], cutoffs: ['high'], weights: 'quadratic' as const }, primaryCutoff: 0 }],
  ];
  for (const [what, s] of ok) {
    it(what, () => {
      expect(problems(s)).toEqual([]);
    });
  }

  it('a scored plan needs no product threshold: the cut-offs are its operating points', () => {
    const p = scored(KI67);
    expect(p.thresholds).toEqual([]);
    expect(validatePlan(p)).toEqual([]);
    const todo = preLockChecklist({ plan: p, dataBlocking: [], hasData: true });
    expect(todo).toEqual([]);
    // A binary plan still needs one.
    expect(validatePlan(base())).toContain('thresholds: product "A" needs a threshold');
  });
});

describe('a guideline, a scale or a cut-off that does not fit is refused, by field', () => {
  const bad: [string, ScoringPlan, Partial<AnalysisPlan>, string][] = [
    ['a HER2 year the guideline does not have', { ...HER2, guideline: { id: 'asco-cap-her2', year: 2020 } }, {}, 'scoring.guideline: ASCO/CAP HER2 has the years 2018 and 2023'],
    ['an ER/PR year', { ...ER, guideline: { id: 'asco-cap-er-pr', year: 2010 } }, {}, 'scoring.guideline: ASCO/CAP ER/PR has the year 2020'],
    ['a Ki-67 year', { ...KI67, guideline: { id: 'ikwg-ki67', year: 2011 } }, {}, 'scoring.guideline: IKWG Ki-67 has the year 2021'],
    ['an ISUP year', { ...GLEASON, guideline: { id: 'isup-gleason', year: 2005 } }, {}, 'scoring.guideline: ISUP Gleason grading has the years 2014 and 2019'],
    ['a GUPS year', { ...GLEASON, guideline: { id: 'gups-gleason', year: 2014 } }, {}, 'scoring.guideline: GUPS Gleason grading has the year 2019'],
    ['an AJCC year', { ...NODE, guideline: { id: 'ajcc-8-lymph-node', year: 2010 } }, {}, 'scoring.guideline: AJCC 8th edition has the year 2017'],
    ['a guideline not in the list', { ...KI67, guideline: { id: 'who-2019' as never, year: 2019 } }, {}, 'scoring.guideline.id must be one of asco-cap-her2, asco-cap-er-pr, ikwg-ki67, isup-gleason, gups-gleason, ajcc-8-lymph-node'],
    ['a guideline for another marker', { ...HER2, guideline: { id: 'ikwg-ki67', year: 2021 } }, {}, 'scoring.guideline: IKWG Ki-67 is for Ki-67, not HER2'],
    ['ultralow under the 2018 guideline', { ...HER2, scale: { kind: 'ordinal', levels: ['0', 'ultralow', '1+', '2+', '3+'], cutoffs: ['1+'], weights: 'quadratic' as const }, primaryCutoff: 0 }, {}, 'scoring.scale: ASCO/CAP HER2 2018 scores HER2 as 0, 1+, 2+, 3+'],
    ['HER2 on a continuous scale', { ...HER2, scale: KI67.scale }, {}, 'scoring.scale: ASCO/CAP HER2 2018 scores HER2 as 0, 1+, 2+, 3+'],
    ['HER2 2023 levels in another order', { ...HER2, guideline: { id: 'asco-cap-her2', year: 2023 }, scale: { kind: 'ordinal', levels: ['0', '1+', 'ultralow', '2+', '3+'], cutoffs: ['1+'], weights: 'quadratic' as const }, primaryCutoff: 0 }, {}, 'scoring.scale: ASCO/CAP HER2 2023 scores HER2 as 0, 1+, 2+, 3+, or 0, ultralow, 1+, 2+, 3+'],
    ['an ER cut-off the guideline does not have', scale(ER, { cutoffs: [{ value: 5, equalGoes: 'upper' }] }), {}, 'scoring.scale.cutoffs: ASCO/CAP ER/PR 2020 has the cut-offs 1% (1% or more) and 10% (10% or less is ER low positive)'],
    ['the ER 1 % cut-off on the wrong side', scale(ER, { cutoffs: [{ value: 1, equalGoes: 'lower' }] }), {}, 'scoring.scale.cutoffs: ASCO/CAP ER/PR 2020 has the cut-offs 1% (1% or more) and 10% (10% or less is ER low positive)'],
    ['ER categories with other names', { ...ER, scale: { kind: 'ordinal', levels: ['neg', 'pos'], cutoffs: ['pos'], weights: 'quadratic' as const } }, {}, 'scoring.scale: ASCO/CAP ER/PR 2020 scores ER as the percent of positive tumour cells, 0 to 100, or as negative, low positive, positive'],
    ['a Ki-67 cut-off IKWG does not have', scale(KI67, { cutoffs: [{ value: 20, equalGoes: 'upper' }] }), { }, 'scoring.scale.cutoffs: IKWG Ki-67 2021 has the cut-offs 5% (5% or less) and 30% (30% or more)'],
    ['Ki-67 as an H-score under IKWG', { ...KI67, scale: { kind: 'continuous', measure: 'h-score', min: 0, max: 300, cutoffs: [{ value: 30, equalGoes: 'upper' }], differences: { kind: 'absolute' as const, logOffset: null } } }, {}, 'scoring.scale: IKWG Ki-67 2021 scores Ki-67 as the percent of positive tumour cells, 0 to 100'],
    ['Gleason patterns instead of Grade Groups', { ...GLEASON, scale: { kind: 'ordinal', levels: ['3+3', '3+4', '4+3'], cutoffs: ['3+4'], weights: 'quadratic' as const } }, {}, 'scoring.scale: ISUP Gleason grading 2014 scores Grade Groups 1, 2, 3, 4, 5'],
    ['lymph-node categories with other names', { ...NODE, scale: { kind: 'ordinal', levels: ['N0', 'N1'], cutoffs: ['N1'], weights: 'quadratic' as const } }, {}, 'scoring.scale: AJCC 8th edition 2017 scores lymph-node metastasis as negative, ITC, micrometastasis, macrometastasis'],
    ['cut-offs out of order', scale(KI67, { cutoffs: [{ value: 30, equalGoes: 'upper' }, { value: 5, equalGoes: 'lower' }] }), {}, 'scoring.scale.cutoffs must be in ascending order, each once'],
    ['a cut-off twice', { ...KI67, guideline: null, scale: { ...KI67.scale, cutoffs: [{ value: 30, equalGoes: 'upper' }, { value: 30, equalGoes: 'lower' }] } as ScoringPlan['scale'] }, {}, 'scoring.scale.cutoffs must be in ascending order, each once'],
    ['a cut-off outside the scale', { ...KI67, guideline: null, scale: { ...KI67.scale, cutoffs: [{ value: 120, equalGoes: 'upper' }] } as ScoringPlan['scale'], primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs[0]: 120 is outside the scale, 0 to 100'],
    ['a cut-off that splits nothing', { ...KI67, guideline: null, scale: { ...KI67.scale, cutoffs: [{ value: 0, equalGoes: 'upper' }] } as ScoringPlan['scale'], primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs[0]: every value is on one side of it; it splits nothing'],
    ['no cut-off', { ...KI67, guideline: null, scale: { ...KI67.scale, cutoffs: [] } as ScoringPlan['scale'], primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs needs at least 1 item'],
    ['a cut-off that is not a number', { ...KI67, guideline: null, scale: { ...KI67.scale, cutoffs: [{ value: Number.NaN, equalGoes: 'upper' }] } as ScoringPlan['scale'], primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs[0].value must be a finite number'],
    ['a range that is not the measure’s', scale(KI67, { max: 300 }), {}, 'scoring.scale: the percent of positive tumour cells runs from 0 to 100'],
    ['an ordinal cut-off that is not a level', { ...HER2, scale: { ...HER2_ORDINAL, cutoffs: ['4+'] }, primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs: "4+" is not one of the levels'],
    ['an ordinal cut-off at the lowest level', { ...HER2, scale: { ...HER2_ORDINAL, cutoffs: ['0'] }, primaryCutoff: 0 }, {}, 'scoring.scale.cutoffs: the lowest level "0" splits nothing; a cut-off names the level the upper side starts at'],
    ['ordinal cut-offs out of order', { ...HER2, scale: { ...HER2_ORDINAL, cutoffs: ['3+', '1+'] } }, {}, 'scoring.scale.cutoffs must be in ascending order, each once'],
    ['a level twice', { ...KI67, marker: 'other', antibody: null, guideline: null, scale: { kind: 'ordinal', levels: ['low', 'Low', 'high'], cutoffs: ['high'], weights: 'quadratic' as const }, primaryCutoff: 0 }, {}, 'scoring.scale.levels lists a level twice'],
    ['one level only', { ...KI67, marker: 'other', antibody: null, guideline: null, scale: { kind: 'ordinal', levels: ['all'], cutoffs: [], weights: 'quadratic' as const }, primaryCutoff: 0 }, {}, 'scoring.scale.levels needs at least 2 items'],
    ['a primary cut-off that is not one of them', { ...KI67, primaryCutoff: 2 }, {}, 'scoring.primaryCutoff must name one of the cut-offs (0 to 1)'],
    ['an immunostain with no antibody', { ...KI67, antibody: null }, {}, 'scoring.antibody: an immunostain needs its antibody clone'],
    ['an empty antibody clone', { ...KI67, antibody: { clone: ' ' } }, {}, 'scoring.antibody.clone must not be empty'],
    ['a Gleason grade with an antibody', { ...GLEASON, antibody: { clone: 'clone-x' } }, {}, 'scoring.antibody: Gleason grading is not an immunostain; set it to null'],
    ['TPS for Ki-67', { ...KI67, guideline: null, scale: { kind: 'continuous', measure: 'tps', min: 0, max: 100, cutoffs: [{ value: 1, equalGoes: 'upper' }], differences: { kind: 'absolute' as const, logOffset: null } }, primaryCutoff: 0 }, {}, 'scoring.scale: TPS and CPS are PD-L1 scores'],
    ['Gleason on a continuous scale', { ...GLEASON, guideline: null, scale: KI67.scale, primaryCutoff: 0 }, {}, 'scoring.scale: Gleason grades and lymph-node categories are ordinal'],
    ['no platform', { ...KI67, platform: '' }, {}, 'scoring.platform must not be empty'],
    ['no tissue', { ...KI67, tissue: '' }, {}, 'scoring.tissue must not be empty'],
    ['a scoring method not in the list', { ...KI67, method: 'average' as never }, {}, 'scoring.method must be one of global, hotspot'],
    ['an annotated region without its file', { ...KI67, region: { source: 'annotated-region', label: 'invasive tumour', annotationSha256: null } }, {}, 'scoring.region: an annotated region needs its label and the annotation file’s SHA-256'],
    ['a whole slide with a label', { ...KI67, region: { source: 'whole-slide', label: 'tumour', annotationSha256: null } }, {}, 'scoring.region: the whole slide has no label or annotation file; set them to null'],
    ['a key the schema does not have', { ...KI67, magnification: '40x' } as never, {}, 'scoring.magnification is not a plan field'],
    ['a scored endpoint with a threshold', KI67, { thresholds: [{ productId: 'A', threshold: 30, positiveWhen: 'score>=threshold' }] }, 'thresholds: a scored endpoint uses its cut-offs; set no thresholds'],
    ['a scored endpoint on radiology', KI67, { domain: 'radiology', unitLevel: 'exam', slideIds: null }, 'scoring is for pathology slides in this version; leave it out'],
    ['a finding-level endpoint', KI67, { endpoints: { primary: { id: 'primary', metric: 'finding-sensitivity', productId: 'A', target: null }, secondary: [] } }, 'endpoints: finding-level endpoints do not apply to a scored endpoint'],
    // E2 computes a scored endpoint per slide: no aggregation of any rule (#288 E2).
    ['any-positive aggregation', KI67, { aggregation: { to: 'patient', rule: 'any-positive' } }, 'aggregation: combining slides into cases or patients is for yes/no endpoints at a threshold; set it to null for a scored endpoint'],
    ['max aggregation', KI67, { aggregation: { to: 'patient', rule: 'max' } }, 'aggregation: combining slides into cases or patients is for yes/no endpoints at a threshold; set it to null for a scored endpoint'],
  ];
  for (const [what, s, patch, message] of bad) {
    it(what, () => {
      expect(problems(s, patch)).toContain(message);
    });
  }

  it('null is not a scoring: a binary plan leaves the key out', () => {
    expect(validatePlan({ ...base(), scoring: null } as never)).toContain('scoring: leave it out for a yes/no endpoint');
  });
});

describe('a binary plan hashes exactly as before', () => {
  it('has no scoring key, and the locked fixtures of D2 and S3 still verify and hash the same', async () => {
    expect('scoring' in base()).toBe(false);
    for (const path of ['e2e/fixtures/pathology-locked-study.json', 'e2e/fixtures/study-results/pathology-study.json']) {
      const { study } = JSON.parse(readFileSync(path, 'utf8')) as { study: Study };
      expect((await verifyStudy(study)).ok, path).toBe(true);
      for (const v of study.versions) {
        expect('scoring' in v.plan, path).toBe(false);
        expect(await planSha256(v.plan), path).toBe(v.planSha256);
        expect(validatePlan(v.plan, { locked: true }), path).toEqual([]);
      }
    }
  });

  it('a scoring block changes the hash, and so does each of its fields', async () => {
    const b = await planSha256({ ...base(), thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }] });
    const k = await planSha256(scored(KI67));
    expect(k).not.toBe(b);
    const edits: ScoringPlan[] = [
      { ...KI67, antibody: { clone: 'clone-2' } },
      { ...KI67, platform: 'Another stainer' },
      { ...KI67, tissue: 'Breast, excision' },
      { ...KI67, method: 'hotspot' },
      { ...KI67, guideline: null },
      { ...KI67, primaryCutoff: 0 },
      scale(KI67, { cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 25, equalGoes: 'upper' }] }),
      scale(KI67, { cutoffs: [{ value: 5, equalGoes: 'upper' }, { value: 30, equalGoes: 'upper' }] }),
      { ...KI67, region: { source: 'annotated-region', label: 'invasive tumour', annotationSha256: h('e') } },
    ];
    const seen = new Set([k]);
    for (const e of edits) seen.add(await planSha256(scored(e)));
    expect(seen.size).toBe(edits.length + 1);
  });

  it('lists the scoring fields among the plan fields, so the results code may read them', () => {
    const paths = planFieldPaths();
    for (const p of [
      'scoring',
      'scoring.marker',
      'scoring.antibody.clone',
      'scoring.platform',
      'scoring.tissue',
      'scoring.method',
      'scoring.guideline.id',
      'scoring.guideline.year',
      'scoring.scale.kind',
      'scoring.scale.measure',
      'scoring.scale.min',
      'scoring.scale.max',
      'scoring.scale.cutoffs[].value',
      'scoring.scale.cutoffs[].equalGoes',
      'scoring.scale.levels',
      'scoring.primaryCutoff',
      'scoring.region.source',
      'scoring.region.label',
      'scoring.region.annotationSha256',
    ]) {
      expect(paths, p).toContain(p);
    }
  });
});

describe('changing a scoring field after the lock is an amendment', () => {
  async function lockedKi67(): Promise<Study> {
    return lockStudy(await createStudy(scored(KI67), { ...ctx, id: 'study_ki67' }), DATA, ctx);
  }

  it('the scoring field is an amendment field', () => {
    expect(changeClassOfPath(['scoring'])).toBe('amendment');
  });

  const edits: [string, ScoringPlan][] = [
    // IKWG fixes its cut-offs, so a 20 % cut-off names no guideline.
    ['a cut-off', { ...scale(KI67, { cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 20, equalGoes: 'upper' }] }), guideline: null }],
    ['the primary cut-off', { ...KI67, primaryCutoff: 0 }],
    ['the antibody clone', { ...KI67, antibody: { clone: 'clone-2' } }],
    ['the platform', { ...KI67, platform: 'Another stainer' }],
    ['the tissue', { ...KI67, tissue: 'Breast, excision' }],
    ['the scoring method', { ...KI67, method: 'hotspot' }],
    ['the guideline', { ...KI67, guideline: null }],
    ['the scoring region', { ...KI67, region: { source: 'annotated-region', label: 'invasive tumour', annotationSha256: h('e') } }],
    [
      'the scale',
      { ...KI67, marker: 'other', antibody: null, guideline: null, scale: { kind: 'continuous', measure: 'h-score', min: 0, max: 300, cutoffs: [{ value: 100, equalGoes: 'upper' }], differences: { kind: 'absolute', logOffset: null } }, primaryCutoff: 0 },
    ],
    ['the Bland–Altman differences', scale(KI67, { differences: { kind: 'log', logOffset: 0.5 } })],
  ];
  for (const [what, next] of edits) {
    it(what, async () => {
      const s = await lockedKi67();
      const v = s.versions[0]!;
      const p = { ...v.plan, scoring: next };
      expect(validatePlan(p)).toEqual([]);
      expect(classifyChange(v, { plan: p, data: v.data, dataSha256: v.dataSha256 })).toEqual({ kind: 'amendment', changedFields: ['scoring'], newStudyBecause: [] });
      const amended = await amendStudy(s, { plan: p, reason: REASON }, { ...ctx, now: '2026-12-28T11:00:00.000Z' });
      expect(amended.versions[1]!.classification).toBe('amendment');
      expect(amended.versions[1]!.changedFields).toEqual(['scoring']);
      expect((await verifyStudy(amended)).ok).toBe(true);
    });
  }

  it('turning a yes/no endpoint into a scored one, or back, is a new study (the primary endpoint changes)', async () => {
    const s = await lockedKi67();
    const v = s.versions[0]!;
    const binary: AnalysisPlan = { ...v.plan, thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }] };
    delete binary.scoring;
    const c = classifyChange(v, { plan: binary, data: v.data, dataSha256: v.dataSha256 });
    expect(c.kind).toBe('new-study');
    expect(c.newStudyBecause).toContain('the endpoint changed between a yes/no and a scored endpoint');
    await expect(amendStudy(s, { plan: binary, reason: REASON }, ctx)).rejects.toBeInstanceOf(NewStudyRequiredError);
    const back = classifyChange({ plan: binary, data: v.data, dataSha256: v.dataSha256 }, { plan: v.plan, data: v.data, dataSha256: v.dataSha256 });
    expect(back.kind).toBe('new-study');
  });
});

describe('the plan form words the scoring fields before the lock', () => {
  it('Ki-67: every field in words, the primary cut-off marked', () => {
    expect(scoringWords(KI67)).toEqual([
      { label: 'Scored', text: 'Ki-67' },
      { label: 'Antibody clone', text: 'MIB-1' },
      { label: 'Platform', text: 'Automated stainer, laboratory protocol 4' },
      { label: 'Tissue', text: 'Breast, invasive carcinoma, core biopsy' },
      { label: 'Scoring method', text: 'Global: the whole region is scored' },
      { label: 'Guideline', text: 'IKWG 2021' },
      { label: 'Scale', text: 'Continuous: percent of positive tumour cells, 0 to 100%' },
      { label: 'Cut-offs', text: '5%: 5% or less against above 5%; 30% (primary): 30% or more against below 30%' },
      { label: 'Bland–Altman differences', text: 'Product − reference, in percentage points' },
      { label: 'Scoring region', text: 'Whole slide' },
    ]);
  });

  it('HER2 2023 with ultralow, Gleason, lymph nodes and ER: the guideline and the ordinal cut-offs in words', () => {
    const w = (s: ScoringPlan) => Object.fromEntries(scoringWords(s).map((x) => [x.label, x.text]));
    const her2 = w({ ...HER2, guideline: { id: 'asco-cap-her2', year: 2023 }, scale: { kind: 'ordinal', levels: ['0', 'ultralow', '1+', '2+', '3+'], cutoffs: ['ultralow', '1+', '3+'], weights: 'quadratic' as const }, primaryCutoff: 1 });
    expect(her2.Guideline).toBe('ASCO/CAP 2023 update (HER2-low and ultralow)');
    expect(her2.Scale).toBe('Ordinal, lowest to highest: 0, ultralow, 1+, 2+, 3+');
    expect(her2['Cut-offs']).toBe('ultralow: 0 against ultralow or higher; 1+ (primary): ultralow or lower against 1+ or higher; 3+: 2+ or lower against 3+');
    expect(w(HER2).Guideline).toBe('ASCO/CAP 2018');
    expect(w(GLEASON)['Antibody clone']).toBe('None: not an immunostain');
    expect(w(GLEASON).Guideline).toBe('ISUP 2014');
    expect(w({ ...GLEASON, guideline: { id: 'gups-gleason', year: 2019 } }).Guideline).toBe('GUPS 2019');
    expect(w(NODE).Guideline).toBe('AJCC 8th edition categories (2017)');
    expect(w(ER).Guideline).toBe('ASCO/CAP 2020 (with ER low positive)');
    expect(w(ER)['Cut-offs']).toBe('1% (primary): 1% or more against below 1%; 10%: 10% or less against above 10%');
    expect(w({ ...KI67, method: 'hotspot', guideline: null })['Scoring method']).toBe('Hot spot: the area of highest expression is scored');
    expect(w({ ...KI67, guideline: null }).Guideline).toBe('None named');
    expect(w({ ...KI67, region: { source: 'annotated-region', label: 'invasive tumour', annotationSha256: h('e') } })['Scoring region']).toBe(`Annotated region “invasive tumour”, annotation file SHA-256 ${h('e')}`);
  });
});
