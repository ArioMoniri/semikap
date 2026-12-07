/**
 * Logistic recalibration: calibration slope and intercept with Wald CIs.
 * Reference: statsmodels 0.15.0 GLM(Binomial) on logit(p) (slope model) and with
 * offset logit(p) (calibration-in-the-large), conf_int(0.05); Spiegelhalter z and O/E
 * from their closed forms in NumPy/SciPy. Dataset D1 from the evaluation research notes.
 */

import { describe, expect, it } from 'vitest';
import { calibrationSummary } from '../src/lib/eval/calibration';

const Y = [1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const PA = [0.92, 0.81, 0.75, 0.66, 0.58, 0.44, 0.35, 0.22, 0.61, 0.48, 0.33, 0.29, 0.25, 0.18, 0.15, 0.12, 0.09, 0.07, 0.05, 0.03];
const PB = [0.85, 0.7, 0.72, 0.4, 0.62, 0.3, 0.28, 0.35, 0.55, 0.52, 0.41, 0.2, 0.35, 0.1, 0.22, 0.08, 0.15, 0.12, 0.02, 0.06];

describe('calibrationSummary', () => {
  it('matches statsmodels for model A', () => {
    const c = calibrationSummary(Y, PA);
    expect(c.converged).toBe(true);
    expect(c.slope).toBeCloseTo(1.5971672207260625, 7);
    expect(c.slopeCi[0]).toBeCloseTo(0.2151467181498845, 6);
    expect(c.slopeCi[1]).toBeCloseTo(2.979187723302241, 6);
    expect(c.slopeModelIntercept).toBeCloseTo(0.4711200833645153, 7);
    expect(c.intercept).toBeCloseTo(0.1890722061473783, 7);
    expect(c.interceptCi[0]).toBeCloseTo(-0.8865421713987355, 6);
    expect(c.interceptCi[1]).toBeCloseTo(1.264686583693492, 6);
    expect(c.observedExpected).toBeCloseTo(1.084010840108401, 12);
    expect(c.spiegelhalterZ).toBeCloseTo(-0.6401880436629875, 12);
    expect(c.spiegelhalterP).toBeCloseTo(0.52205035494485, 6);
  });
  it('matches statsmodels for model B', () => {
    const c = calibrationSummary(Y, PB);
    expect(c.slope).toBeCloseTo(1.5231033500026525, 7);
    expect(c.slopeCi[0]).toBeCloseTo(0.153069438618185, 6);
    expect(c.slopeCi[1]).toBeCloseTo(2.8931372613871202, 6);
    expect(c.intercept).toBeCloseTo(0.2855285870430459, 7);
    expect(c.interceptCi[0]).toBeCloseTo(-0.7517954624542535, 6);
    expect(c.interceptCi[1]).toBeCloseTo(1.3228526365403455, 6);
  });
  it('flags perfect separation instead of returning a huge slope as if valid', () => {
    const c = calibrationSummary([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]);
    expect(c.converged).toBe(false);
  });
  it('validates input', () => {
    expect(() => calibrationSummary([1, 0], [0.5])).toThrow(/same length/);
    expect(() => calibrationSummary([1, 1, 1], [0.2, 0.3, 0.4])).toThrow(/both outcomes/);
    expect(() => calibrationSummary([1, 0], [1.2, 0.3])).toThrow(/probabilit/);
  });
});
