/**
 * Weak calibration of predicted probabilities by logistic recalibration
 * (Cox 1958; Van Calster et al. 2016, "calibration hierarchy").
 *
 *  - Calibration slope: logit P(y = 1) = a + b · logit(p). Ideal b = 1; b < 1 means the
 *    predictions are too extreme (typical of overfitting), b > 1 too timid.
 *  - Calibration intercept (calibration-in-the-large): logit P(y = 1) = a + logit(p)
 *    (logit(p) as an offset). Ideal a = 0; a > 0 means risks are underestimated.
 *  - O/E = Σy / Σp and Spiegelhalter's z = Σ(y − p)(1 − 2p) / √Σ(1 − 2p)² p(1 − p).
 *
 * Both models are fitted by Newton–Raphson (IRLS) to |Δβ| < 1e-12; Wald CIs use
 * β ± z_{1−α/2}·SE from the inverse Fisher information, as statsmodels' GLM does.
 * Probabilities are clipped to [1e-9, 1 − 1e-9] before taking logits.
 *
 * Pure and dependency-free.
 */

import { normalQuantile, normalTwoTailedP } from '../stats/normal';

export interface CalibrationSummary {
  n: number;
  /** Calibration slope b. */
  slope: number;
  slopeCi: [number, number];
  /** Intercept a of the slope model (not the calibration intercept). */
  slopeModelIntercept: number;
  /** Calibration intercept (calibration-in-the-large). */
  intercept: number;
  interceptCi: [number, number];
  observedExpected: number;
  spiegelhalterZ: number;
  spiegelhalterP: number;
  /** False when a fit did not converge (e.g. perfect separation); estimates are then not usable. */
  converged: boolean;
}

const EPS = 1e-9;
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Fit logit P = b0 + b1·x (+ offset). With `slope: false`, fit b0 only with x as offset. */
function fitLogistic(
  y: readonly number[],
  x: readonly number[],
  slope: boolean,
): { beta: [number, number]; cov: [[number, number], [number, number]]; converged: boolean } {
  let b0 = 0;
  let b1 = slope ? 1 : 0;
  let converged = false;
  let h00 = 0;
  let h01 = 0;
  let h11 = 0;
  for (let it = 0; it < 100; it++) {
    let g0 = 0;
    let g1 = 0;
    h00 = 0;
    h01 = 0;
    h11 = 0;
    for (let i = 0; i < y.length; i++) {
      const eta = slope ? b0 + b1 * x[i]! : b0 + x[i]!;
      const mu = sigmoid(eta);
      const w = mu * (1 - mu);
      const r = y[i]! - mu;
      g0 += r;
      h00 += w;
      if (slope) {
        g1 += r * x[i]!;
        h01 += w * x[i]!;
        h11 += w * x[i]! * x[i]!;
      }
    }
    let d0: number;
    let d1 = 0;
    if (slope) {
      const det = h00 * h11 - h01 * h01;
      if (!(det > 0)) break;
      d0 = (h11 * g0 - h01 * g1) / det;
      d1 = (h00 * g1 - h01 * g0) / det;
    } else {
      if (!(h00 > 0)) break;
      d0 = g0 / h00;
    }
    b0 += d0;
    b1 += d1;
    if (!Number.isFinite(b0) || !Number.isFinite(b1) || Math.abs(b0) > 1e3 || Math.abs(b1) > 1e3) break;
    if (Math.max(Math.abs(d0), Math.abs(d1)) < 1e-12) {
      converged = true;
      break;
    }
  }
  // Covariance at the final estimate (inverse Fisher information).
  h00 = 0;
  h01 = 0;
  h11 = 0;
  for (let i = 0; i < y.length; i++) {
    const mu = sigmoid(slope ? b0 + b1 * x[i]! : b0 + x[i]!);
    const w = mu * (1 - mu);
    h00 += w;
    h01 += w * x[i]!;
    h11 += w * x[i]! * x[i]!;
  }
  if (slope) {
    const det = h00 * h11 - h01 * h01;
    return { beta: [b0, b1], cov: [[h11 / det, -h01 / det], [-h01 / det, h00 / det]], converged };
  }
  return { beta: [b0, 0], cov: [[1 / h00, 0], [0, 0]], converged };
}

/** Calibration slope and intercept with Wald (1 − α) CIs, O/E and Spiegelhalter's test. */
export function calibrationSummary(y: readonly number[], p: readonly number[], alpha = 0.05): CalibrationSummary {
  if (y.length !== p.length) throw new Error('Calibration: labels and probabilities must have the same length.');
  if (y.some((v) => v !== 0 && v !== 1)) throw new Error('Calibration: labels must be 0 or 1.');
  if (p.some((v) => !(v >= 0 && v <= 1))) throw new Error('Calibration: scores must be probabilities in [0, 1].');
  const pos = y.reduce((a, b) => a + b, 0);
  if (pos === 0 || pos === y.length) throw new Error('Calibration: need both outcomes (positives and negatives).');
  const lp = p.map((v) => {
    const c = Math.min(1 - EPS, Math.max(EPS, v));
    return Math.log(c / (1 - c));
  });
  const z = normalQuantile(1 - alpha / 2);
  const s = fitLogistic(y, lp, true);
  const o = fitLogistic(y, lp, false);
  const seSlope = Math.sqrt(s.cov[1][1]);
  const seInt = Math.sqrt(o.cov[0][0]);
  let num = 0;
  let den = 0;
  for (let i = 0; i < y.length; i++) {
    const pi = p[i]!;
    num += (y[i]! - pi) * (1 - 2 * pi);
    den += (1 - 2 * pi) ** 2 * pi * (1 - pi);
  }
  const sz = den > 0 ? num / Math.sqrt(den) : NaN;
  return {
    n: y.length,
    slope: s.beta[1],
    slopeCi: [s.beta[1] - z * seSlope, s.beta[1] + z * seSlope],
    slopeModelIntercept: s.beta[0],
    intercept: o.beta[0],
    interceptCi: [o.beta[0] - z * seInt, o.beta[0] + z * seInt],
    observedExpected: pos / p.reduce((a, b) => a + b, 0),
    spiegelhalterZ: sz,
    spiegelhalterP: Number.isFinite(sz) ? normalTwoTailedP(sz) : NaN,
    converged: s.converged && o.converged,
  };
}
