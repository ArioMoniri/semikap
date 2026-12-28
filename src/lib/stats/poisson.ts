/**
 * The Garwood (1936) exact interval for a Poisson count (#258 H1,
 * sprint-patho-eval §4.3): for k events, [χ²_{α/2}(2k) / 2, χ²_{1−α/2}(2k + 2) / 2],
 * which is the α/2 quantile of Gamma(k, 1) and the 1 − α/2 quantile of
 * Gamma(k + 1, 1). Divide by the exposure (for example mm² of tissue) for a
 * rate. It assumes the events are Poisson; false positives cluster on some
 * slides, so it is narrower than the truth then, and is a check beside the
 * cluster bootstrap, never the primary interval.
 *
 * Pure module.
 */
import { gammaP } from './gamma';

/**
 * The p quantile of Gamma(a, 1): the x with P(a, x) = p, by bisection on the
 * regularised incomplete gamma function, to about 1e-14 relative.
 */
function gammaQuantile(p: number, a: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError('gammaQuantile: p must be in (0, 1).');
  if (!(a > 0) || !Number.isFinite(a)) throw new RangeError('gammaQuantile: the shape must be a positive number.');
  let lo = 0;
  let hi = Math.max(1, a);
  while (gammaP(a, hi) < p) {
    lo = hi;
    hi *= 2;
  }
  for (let i = 0; i < 300 && hi - lo > 1e-15 * hi; i++) {
    const mid = 0.5 * (lo + hi);
    if (gammaP(a, mid) < p) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Garwood exact (1 − α) interval for a Poisson count k (a whole number ≥ 0). The lower bound of k = 0 is 0. */
export function garwoodInterval(k: number, alpha = 0.05): { low: number; high: number } {
  if (!Number.isInteger(k) || k < 0) throw new RangeError('garwoodInterval: k must be a whole number ≥ 0.');
  if (!(alpha > 0 && alpha < 1)) throw new RangeError('garwoodInterval: alpha must be between 0 and 1.');
  return { low: k === 0 ? 0 : gammaQuantile(alpha / 2, k), high: gammaQuantile(1 - alpha / 2, k + 1) };
}
