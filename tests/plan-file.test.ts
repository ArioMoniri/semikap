/**
 * Plan files (#258): a plan saved as JSON and loaded again. The file is the
 * plan, `tamias.plan.v1`, as a draft; reading it is strict and names the
 * field of each problem; a saved plan loads again identical, with the same
 * plan hash; and a loaded plan is never locked.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalV2 } from '../src/lib/plan/canonical';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { PLAN_FILE_MAX_BYTES, planFileText, planFileWords, planSummary, readPlanFile, readPlanFileBytes } from '../src/lib/plan/plan-file';

type Fixture = { draft?: { draft: AnalysisPlan }; locked?: { versions: { plan: AnalysisPlan }[] }; study?: { versions: { plan: AnalysisPlan }[] } };
const fixture = (name: string) => JSON.parse(readFileSync(`e2e/fixtures/${name}.json`, 'utf8')) as Fixture;
const lockedPlan = (f: Fixture) => (f.locked ?? f.study)!.versions[0]!.plan;

const PLANS: [string, AnalysisPlan][] = [
  ['Ki-67 (continuous)', fixture('pathology-ki67-study').draft!.draft],
  ['HER2 (ordinal)', fixture('pathology-her2-study').draft!.draft],
  ['Ki-67 with readers', fixture('pathology-ki67-readers-study').draft!.draft],
  ['Ki-67 on an annotated region', fixture('pathology-ki67-region-study').draft!.draft],
  ['slide QC', fixture('pathology-qc-study').draft!.draft],
  ['cell classes', { ...lockedPlan(fixture('pathology-ki67-cells-study')), appVersion: null, statsVersion: null, dataSha256: null }],
  ['yes/no pathology', { ...lockedPlan(fixture('pathology-locked-study')), appVersion: null, statsVersion: null, dataSha256: null }],
];

const blank = draftPlan({ title: '', domain: 'radiology', intendedUse: '', population: { description: '', sites: [] }, products: [{ id: 'A', name: 'Product A', version: '' }], productUnderTest: 'A' });

function read(text: string) {
  const r = readPlanFile(text);
  if (!r.ok) throw new Error(r.problems.join('\n'));
  return r;
}

describe('plan file: save, then load, gives the same draft', () => {
  for (const [name, plan] of PLANS) {
    it(`${name}: identical plan and plan hash`, async () => {
      const saved = planFileText(plan);
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const r = read(saved.text);
      expect(r.plan).toEqual(plan);
      expect(canonicalV2(r.plan)).toBe(canonicalV2(plan));
      expect(await planSha256(r.plan)).toBe(await planSha256(plan));
      expect(r.clearedLock).toBe(false);
      expect(r.beforeLock).toEqual(validatePlan(plan));
      // Saving it again gives the same bytes.
      expect(planFileText(r.plan)).toEqual(saved);
    });
  }

  it('a new draft with empty boxes saves and loads again as it was; what the lock still needs is listed', () => {
    const saved = planFileText(blank);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const r = read(saved.text);
    expect(r.plan).toEqual(blank);
    expect(r.beforeLock).toContain('title must not be empty');
    expect(r.beforeLock).toContain('population.sites needs at least 1 item');
  });

  it('the file is the plan in canonical key order, indented, ending with a newline', () => {
    const saved = planFileText(PLANS[0]![1]);
    if (!saved.ok) throw new Error('not saved');
    expect(saved.text.endsWith('}\n')).toBe(true);
    expect(saved.text).toBe(`${JSON.stringify(JSON.parse(canonicalV2(PLANS[0]![1])), null, 2)}\n`);
    expect(Object.keys(JSON.parse(saved.text) as object)[0]).toBe('aggregation');
  });

  it('a box that does not hold a number keeps the plan from being saved, by the field', () => {
    const p = { ...blank, prevalences: [{ label: 'screening', value: NaN, source: 'registry' }] };
    expect(planFileText(p)).toEqual({ ok: false, problems: ['Field prevalences[0].value: Must be a number.'] });
  });
});

describe('plan file: a loaded plan is a draft, never a locked plan', () => {
  it('the version fields of a locked plan are cleared and said so', async () => {
    const locked = lockedPlan(fixture('pathology-ki67-study'));
    expect(locked.dataSha256).not.toBeNull();
    const r = read(JSON.stringify(locked));
    expect(r.clearedLock).toBe(true);
    expect(r.plan.appVersion).toBeNull();
    expect(r.plan.statsVersion).toBeNull();
    expect(r.plan.dataSha256).toBeNull();
    expect(validatePlan(r.plan, { locked: true })).toEqual(expect.arrayContaining(['dataSha256 is set when the plan is locked']));
    // The same plan as the draft the study was locked from.
    expect(await planSha256(r.plan)).toBe(await planSha256(fixture('pathology-ki67-study').draft!.draft));
  });

  it('the saved file of a locked plan is its draft', () => {
    const saved = planFileText(lockedPlan(fixture('pathology-ki67-study')));
    if (!saved.ok) throw new Error('not saved');
    expect(JSON.parse(saved.text)).toMatchObject({ appVersion: null, statsVersion: null, dataSha256: null });
  });
});

describe('plan file: strict reading, each problem naming its field', () => {
  const ki67 = PLANS[0]![1];
  const edit = (f: (o: Record<string, unknown>) => void) => {
    const o = structuredClone(ki67) as unknown as Record<string, unknown>;
    f(o);
    return JSON.stringify(o);
  };
  const problems = (text: string) => {
    const r = readPlanFile(text);
    expect(r.ok).toBe(false);
    return r.ok ? [] : r.problems;
  };

  it('not JSON, not an object, not a plan', () => {
    expect(problems('{"schema": ')).toEqual(['The file is not JSON. A plan file is the JSON TAMIAS writes with Save plan file.']);
    expect(problems('[1, 2]')).toEqual(['The file holds no plan: a plan file is one JSON object.']);
    expect(problems('{"schema":"tamias.comparison.v1"}')).toEqual(['Field schema: Must be tamias.plan.v1. This file is not a TAMIAS plan file.']);
    expect(problems(JSON.stringify(fixture('pathology-ki67-study').draft))).toEqual([
      'This is a study file, not a plan file. Save the plan from its study with Save plan file, and load that.',
    ]);
  });

  it('a missing field, an unknown field, a wrong type, a value out of range, a value not in the list', () => {
    expect(problems(edit((o) => delete o.failureHandling))).toEqual(['Field failureHandling: Is missing. Give it, or null when it does not apply.']);
    expect(problems(edit((o) => (o.colour = 'red')))).toEqual(['Field colour: TAMIAS plans have no such field. Remove it from the file.']);
    expect(problems(edit((o) => ((o.scoring as { scale: { min: unknown } }).scale.min = '0')))).toEqual(['Field scoring.scale.min: Must be a number.']);
    expect(problems(edit((o) => (o.alpha = 0.9)))).toEqual(['Field alpha: Must be at most 0.5.']);
    expect(problems(edit((o) => ((o.scoring as { method: string }).method = 'average')))).toEqual(['Field scoring.method: Must be one of global, hotspot.']);
    expect(problems(edit((o) => ((o.bootstrap as { seed: number }).seed = 1.5)))).toEqual(['Field bootstrap.seed: Must be a whole number.']);
  });

  it('null where a field must be left out', () => {
    expect(problems(edit((o) => (o.prevalences = null)))).toEqual(['Field prevalences: Leave it out when the plan declares no prevalence.']);
  });

  it('a file larger than a plan, or not UTF-8 text', () => {
    expect(readPlanFileBytes(new Uint8Array(PLAN_FILE_MAX_BYTES + 1))).toEqual({ ok: false, problems: [`The file is ${PLAN_FILE_MAX_BYTES + 1} bytes. A plan file is at most ${PLAN_FILE_MAX_BYTES} bytes.`] });
    expect(readPlanFileBytes(new Uint8Array([0xff, 0xfe, 0x00]))).toEqual({ ok: false, problems: ['The file is not UTF-8 text. A plan file is JSON text.'] });
    const ok = readPlanFileBytes(new TextEncoder().encode(`\uFEFF${JSON.stringify(ki67)}`));
    expect(ok.ok).toBe(true);
  });

  it('a plan that loads but cannot be locked yet says why, without refusing the file', () => {
    const r = read(edit((o) => ((o.scoring as { primaryCutoff: number }).primaryCutoff = 5)));
    expect(r.beforeLock).toEqual(['scoring.primaryCutoff must name one of the cut-offs (0 to 1)']);
  });

  it('message wording', () => {
    expect(planFileWords('scoring.scale.cutoffs[0].value must be a finite number')).toBe('Field scoring.scale.cutoffs[0].value: Must be a number.');
    expect(planFileWords('scoring.region: an annotated region needs its label')).toBe('Field scoring.region: An annotated region needs its label.');
    expect(planFileWords('The file is not JSON.')).toBe('The file is not JSON.');
  });
});

describe('plan file: the summary shown before a loaded plan is used', () => {
  it('a Ki-67 plan: what it evaluates, the product, the endpoint, the scale and cut-offs', () => {
    const s = Object.fromEntries(planSummary(PLANS[0]![1]).map((x) => [x.label, x.text]));
    expect(s).toMatchObject({
      Title: 'Ki-67 in breast biopsies, local check',
      Evaluates: 'Pathology slides',
      Products: 'Product A 1.0 (under test)',
      'Primary endpoint': 'Sensitivity of Product A, no target, so no verdict',
      'Endpoint kind': 'Scored, continuous: read at the cut-offs',
      Scored: 'Ki-67',
      Scale: 'Continuous: percent of positive tumour cells, 0 to 100%',
      'Cut-offs': '5%: 5% or less against above 5%; 30% (primary): 30% or more against below 30%',
      'No output': 'Counts against the product',
    });
  });
});
