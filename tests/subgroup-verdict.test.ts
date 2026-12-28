/**
 * The pre-specified subgroup verdict (#258 slice S4): the fixed rule order of
 * the evaluation review (RE §2.3) with the medical review's wording (RM §2),
 * pinned.
 *
 * The plan's difference is B − A: group B (the subgroup, for example dense
 * breasts) minus group A (the comparison group). RE §2.3 writes its examples
 * as A − B with A the first table, so in these tests group A is RE's first
 * table and the interval is RE's interval with its sign flipped. The
 * intervals come from `newcombeDiff`, pinned to Newcombe 1998 Table II,
 * statsmodels and R in tests/stats-proportions.test.ts.
 *
 * The rule, first match wins:
 *   1. Not enough data: either group has fewer than minN in the measure's denominator.
 *   2. Lower in B by more than δ: the whole interval is below −δ.
 *   3. No shortfall larger than δ in B: the whole interval is above −δ.
 *   4. Inconclusive for B: otherwise (the interval crosses −δ).
 * If the interval excludes 0 a note says so; it never changes the verdict.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SubgroupPlan } from '../src/lib/plan/plan';
import {
  significanceNote,
  SUBGROUP_FIXED_HEADLINES,
  subgroupHeadline,
  subgroupRule,
  subgroupRuleText,
  type SubgroupVerdictKind,
} from '../src/lib/results/format-subgroup';
import { newcombeDiff } from '../src/lib/stats/proportions';

/** The rule on RE's tables: group A = x1/n1 (RE's first), group B = x2/n2. */
function rule(xA: number, nA: number, xB: number, nB: number, o: { margin?: number; minN?: number } = {}) {
  const d = newcombeDiff(xB, nB, xA, nA);
  return { d, kind: subgroupRule({ nA, nB, minN: o.minN ?? 30, margin: o.margin ?? 0.1, low: d.low, high: d.high }) };
}

describe('RE §2.3 pinned verdict tests', () => {
  it('56/70 vs 48/80, δ = 0.10: the interval −0.334 to −0.052 crosses −0.10, so Inconclusive, and the interval excludes 0', () => {
    const { d, kind } = rule(56, 70, 48, 80);
    expect(d.low).toBeCloseTo(-0.3338727, 6);
    expect(d.high).toBeCloseTo(-0.0524315, 6);
    expect(kind).toBe('inconclusive');
    expect(significanceNote(d.low, d.high, 0.05)).toBe('The interval excludes 0: the difference is statistically significant at α = 0.05. This does not change the verdict.');
  });
  it('9/10 vs 3/10, δ = 0.10: the whole interval is below −0.10, so Lower by more than δ; with minN = 30, Not enough data (the rule order)', () => {
    expect(rule(9, 10, 3, 10, { minN: 10 }).kind).toBe('lower');
    expect(rule(9, 10, 3, 10, { minN: 30 }).kind).toBe('not-enough-data');
  });
  it('0/10 vs 0/10: Not enough data with minN = 30, Inconclusive with minN = 5, and no significance note', () => {
    expect(rule(0, 10, 0, 10).kind).toBe('not-enough-data');
    const r = rule(0, 10, 0, 10, { minN: 5 });
    expect(r.kind).toBe('inconclusive');
    expect(significanceNote(r.d.low, r.d.high, 0.05)).toBeNull();
  });
});

describe('the fixed rule order', () => {
  const at = (low: number | null, high: number | null, o: { nA?: number; nB?: number; minN?: number } = {}) =>
    subgroupRule({ nA: o.nA ?? 50, nB: o.nB ?? 50, minN: o.minN ?? 30, margin: 0.1, low, high });

  it('the whole interval above −δ is no shortfall, whichever side of 0 it is on', () => {
    expect(at(-0.08, 0.05)).toBe('no-shortfall');
    expect(at(0.2, 0.4)).toBe('no-shortfall');
    // 48/80 vs 56/70: group B is higher, by 5 to 33 points.
    expect(rule(48, 80, 56, 70).kind).toBe('no-shortfall');
  });
  it('a bound exactly at −δ is not "the whole interval": inconclusive', () => {
    expect(at(-0.1, 0.05)).toBe('inconclusive');
    expect(at(-0.3, -0.1)).toBe('inconclusive');
    expect(at(-0.3, -0.1000001)).toBe('lower');
    expect(at(-0.0999999, 0.2)).toBe('no-shortfall');
  });
  it('not enough data comes first: before an interval that could not be estimated, and before a clear gap', () => {
    expect(at(null, null, { nA: 3 })).toBe('not-enough-data');
    expect(at(-0.9, -0.5, { nB: 29 })).toBe('not-enough-data');
    expect(at(-0.9, -0.5, { nA: 30, nB: 30 })).toBe('lower');
    expect(at(null, null)).toBe('not-estimable');
  });
  it('minN counts the measure’s denominator, per group (an empty group is never a verdict)', () => {
    expect(subgroupRule({ nA: 0, nB: 0, minN: 1, margin: 0.1, low: null, high: null })).toBe('not-enough-data');
  });
});

describe('the verdict strings (RM §2)', () => {
  const b = 'density = D';
  const all: Record<Exclude<SubgroupVerdictKind, 'withheld'>, string> = {
    'not-enough-data': 'Not enough data',
    lower: 'Lower in density = D by more than 10 percentage points',
    'no-shortfall': 'No shortfall larger than 10 percentage points in density = D',
    inconclusive: 'Inconclusive for density = D',
    'not-estimable': 'No verdict: the subgroup difference could not be estimated',
  };
  it.each(Object.entries(all))('%s', (kind, text) => {
    expect(subgroupHeadline(kind as SubgroupVerdictKind, { subgroup: b, margin: 0.1 })).toBe(text);
  });
  it('a version whose results may carry no verdict (decision 1) gets the fixed withheld line', () => {
    expect(subgroupHeadline('withheld', { subgroup: b, margin: 0.1 })).toBe('No verdict: secondary analysis, plan amended after results were seen');
    expect(SUBGROUP_FIXED_HEADLINES.withheld).toBe('No verdict: secondary analysis, plan amended after results were seen');
  });
  it('the margin is written in percentage points, to at most one decimal', () => {
    expect(subgroupHeadline('lower', { subgroup: b, margin: 0.05 })).toBe('Lower in density = D by more than 5 percentage points');
    expect(subgroupHeadline('no-shortfall', { subgroup: b, margin: 0.025 })).toBe('No shortfall larger than 2.5 percentage points in density = D');
  });
  it('the significance note names α and is null when the interval contains 0 or is missing', () => {
    expect(significanceNote(0.01, 0.2, 0.1)).toBe('The interval excludes 0: the difference is statistically significant at α = 0.1. This does not change the verdict.');
    expect(significanceNote(-0.2, 0, 0.05)).toBeNull();
    expect(significanceNote(null, null, 0.05)).toBeNull();
  });
});

describe('the rule wording, shown before the lock and printed with the results (RE §2.3)', () => {
  const sg: SubgroupPlan = {
    field: 'sex',
    groupA: 'M',
    groupB: 'F',
    metric: 'sensitivity',
    productId: 'A',
    margin: 0.05,
    verdictRule: 'newcombe-lower-above-minus-margin',
    interval: 'newcombe-independent',
    minN: 30,
  };
  it('is pinned verbatim', () => {
    expect(subgroupRuleText(sg, { product: 'Product A', alpha: 0.05, unit: 'exam', resampled: 'patient' })).toEqual([
      'Sensitivity of Product A in sex = F (group B) compared with sex = M (group A): the difference B − A, with its two-sided 95 percent interval (Newcombe hybrid score, independent groups) and a margin of 5 percentage points.',
      'Not enough data, if either group has fewer than 30 reference-positive exams.',
      'Lower in sex = F by more than 5 percentage points, if the whole interval is below −5 percentage points.',
      'No shortfall larger than 5 percentage points in sex = F, if the whole interval is above −5 percentage points.',
      'Inconclusive for sex = F, otherwise: the interval crosses −5 percentage points, so the data can neither confirm nor rule out a shortfall of 5 percentage points.',
      'The first rule that applies is the verdict. If the interval also excludes 0, that is noted; it never changes the verdict.',
    ]);
  });
  it('names the bootstrap and the denominator the plan chose', () => {
    const t = subgroupRuleText({ ...sg, metric: 'specificity', interval: 'cluster-bootstrap', minN: 40 }, { product: 'Product A', alpha: 0.1, unit: 'slide', resampled: 'patient' });
    expect(t[0]).toBe(
      'Specificity of Product A in sex = F (group B) compared with sex = M (group A): the difference B − A, with its two-sided 90 percent interval (patient bootstrap) and a margin of 5 percentage points.',
    );
    expect(t[1]).toBe('Not enough data, if either group has fewer than 40 reference-negative slides.');
  });
  it('has no percent sign, so it can be shown before the lock (the e2e test reads "%" as a result on screen)', () => {
    for (const line of subgroupRuleText(sg, { product: 'Product A', alpha: 0.05, unit: 'exam', resampled: 'unit' })) expect(line).not.toContain('%');
  });
});

describe('wording rules', () => {
  const BANNED = /\b(validated|approved|certified|pre-registered|proves|guarantees)\b/i;
  it('no verdict line or rule line says "no difference", "the same", "equivalent" or a banned word', () => {
    const lines = [
      ...(['not-enough-data', 'lower', 'no-shortfall', 'inconclusive', 'not-estimable', 'withheld'] as const).map((k) => subgroupHeadline(k, { subgroup: 'sex = F', margin: 0.1 })),
      ...subgroupRuleText(
        { field: 'sex', groupA: 'M', groupB: 'F', metric: 'sensitivity', productId: 'A', margin: 0.1, verdictRule: 'newcombe-lower-above-minus-margin', interval: 'cluster-bootstrap', minN: 30 },
        { product: 'Product A', alpha: 0.05, unit: 'exam', resampled: 'patient' },
      ),
      significanceNote(0.1, 0.2, 0.05)!,
    ];
    for (const l of lines) {
      expect(l).not.toMatch(/no difference|the same|equivalent|safe\b|passe[sd]?\b/i);
      expect(l).not.toMatch(BANNED);
    }
  });
  it('only the declared subgroup gets a verdict: the exploratory subgroup views never use these strings', () => {
    const root = join(__dirname, '..');
    for (const f of ['src/components/evaluate/ComparisonSubgroups.tsx', 'src/lib/benchmark/subgroup.ts', 'src/lib/benchmark/subgroup-pairs.ts', 'src/lib/monitor/subgroups.ts']) {
      const src = readFileSync(join(root, f), 'utf8');
      expect(src, f).not.toMatch(/format-subgroup|subgroupHeadline|No shortfall larger than|Lower in .* by more than/);
    }
  });
});
