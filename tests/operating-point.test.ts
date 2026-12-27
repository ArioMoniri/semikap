/**
 * Classifier panel operating point (#263): Wilson 95% CIs, x of n and the
 * prevalence next to sensitivity, specificity, PPV and NPV. Reference values:
 * statsmodels proportion_confint(method="wilson").
 */
import { describe, expect, it } from 'vitest';
import { CHOSEN_ON_THESE_CASES, countedRateText, operatingPoint } from '../src/lib/metrics/operating-point';

describe('operatingPoint', () => {
  it('gives each rate its x, n and Wilson interval', () => {
    const p = operatingPoint({ tp: 4, fp: 3, fn: 1, tn: 12 });
    expect(p.sensitivity).toMatchObject({ x: 4, n: 5, estimate: 0.8 });
    // proportion_confint(4, 5, method='wilson') = (0.37553..., 0.96378...)
    expect(p.sensitivity.low).toBeCloseTo(0.3755, 4);
    expect(p.sensitivity.high).toBeCloseTo(0.9638, 4);
    expect(p.specificity).toMatchObject({ x: 12, n: 15 });
    expect(p.ppv).toMatchObject({ x: 4, n: 7 });
    expect(p.npv).toMatchObject({ x: 12, n: 13 });
    expect(p.prevalence).toMatchObject({ x: 5, n: 20, estimate: 0.25 });
  });

  it('writes the estimate, the 95% CI and x of n', () => {
    expect(countedRateText(operatingPoint({ tp: 4, fp: 0, fn: 1, tn: 0 }).sensitivity)).toBe('0.800 (95% CI 0.376–0.964), 4 of 5');
    expect(countedRateText(operatingPoint({ tp: 0, fp: 0, fn: 0, tn: 3 }).ppv)).toBe('n/a, 0 of 0');
  });

  it('names a threshold chosen on the scored cases as optimistic', () => {
    expect(CHOSEN_ON_THESE_CASES).toBe('chosen on these cases (optimistic)');
  });
});
