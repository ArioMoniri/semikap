/**
 * Sensitivity, specificity, PPV and NPV at one threshold, each with its
 * numerator, denominator and Wilson 95% CI, plus the prevalence they were
 * measured at (#263). PPV and NPV hold only at that prevalence.
 */

import { wilsonInterval } from '../benchmark/concordance';

export interface CountedRate {
  x: number;
  n: number;
  /** x / n; NaN when n is 0. */
  estimate: number;
  low: number;
  high: number;
}

export interface OperatingPoint {
  sensitivity: CountedRate;
  specificity: CountedRate;
  ppv: CountedRate;
  npv: CountedRate;
  /** Share of cases with label 1. */
  prevalence: CountedRate;
}

function rate(x: number, n: number): CountedRate {
  const ci = wilsonInterval(x, n);
  return { x, n, estimate: n > 0 ? x / n : NaN, low: ci.low, high: ci.high };
}

export function operatingPoint(cm: { tp: number; fp: number; fn: number; tn: number }): OperatingPoint {
  const { tp, fp, fn, tn } = cm;
  return {
    sensitivity: rate(tp, tp + fn),
    specificity: rate(tn, tn + fp),
    ppv: rate(tp, tp + fp),
    npv: rate(tn, tn + fn),
    prevalence: rate(tp + fn, tp + fp + fn + tn),
  };
}

/** "0.800 (95% CI 0.490–0.943), 4 of 5"; "n/a, 0 of 0" when nothing to count. */
export function countedRateText(r: CountedRate): string {
  if (!(r.n > 0)) return `n/a, 0 of 0`;
  return `${r.estimate.toFixed(3)} (95% CI ${r.low.toFixed(3)}–${r.high.toFixed(3)}), ${r.x} of ${r.n}`;
}

/** A threshold picked on the same cases it is scored on reads better than it will in use. */
export const CHOSEN_ON_THESE_CASES = 'chosen on these cases (optimistic)';
