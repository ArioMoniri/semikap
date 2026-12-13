/**
 * Standard-normal helpers (erf-based), shared by the z-based comparison tests
 * (DeLong, McNemar, Wilcoxon normal approximation). Pure, no dependencies.
 *
 * erf and erfc come from the regularised incomplete gamma function,
 * erf(x) = P(1/2, x²) and erfc(x) = Q(1/2, x²) (Numerical Recipes, 3rd ed.,
 * §6.2: series below x² = 1.5, Lentz continued fraction above). Both keep
 * their relative accuracy (about 1e-15) in the tails, so a p-value of 1e-10 is
 * right to all its printed digits. They replaced the Abramowitz & Stegun
 * 7.1.26 formula (absolute error 1.5e-7), whose relative error reached 1% at
 * p ≈ 1e-14 and which gave p = 1.000000001 at z = 0.
 */

/** ln Γ(1/2) = ln √π. */
const LN_GAMMA_HALF = 0.5 * Math.log(Math.PI);

/** P(1/2, x) by its series (x ≥ 0, used for x < 1.5). */
function gammaPHalfSeries(x: number): number {
  if (x === 0) return 0;
  let ap = 0.5;
  let del = 1 / 0.5;
  let sum = del;
  for (let n = 0; n < 1000; n++) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * 1e-17) break;
  }
  return sum * Math.exp(-x + 0.5 * Math.log(x) - LN_GAMMA_HALF);
}

/** Q(1/2, x) by its continued fraction (modified Lentz; used for x ≥ 1.5). */
function gammaQHalfFraction(x: number): number {
  const tiny = 1e-300;
  let b = x + 1 - 0.5;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - 0.5);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  return Math.exp(-x + 0.5 * Math.log(x) - LN_GAMMA_HALF) * h;
}

/** Complementary error function, accurate relative to its value in the tails. */
export function erfc(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x < 0) return 2 - erfc(-x);
  const z = x * x;
  return z < 1.5 ? 1 - gammaPHalfSeries(z) : gammaQHalfFraction(z);
}

/** Error function (odd; accurate relative to its value near 0 as well). */
export function erf(x: number): number {
  if (Number.isNaN(x)) return NaN;
  const ax = Math.abs(x);
  const z = ax * ax;
  const v = z < 1.5 ? gammaPHalfSeries(z) : 1 - gammaQHalfFraction(z);
  return x < 0 ? -v : v;
}

/** Standard-normal CDF Φ(z) = erfc(−z/√2)/2 (accurate in the lower tail). */
export function normalCdf(z: number): number {
  return 0.5 * erfc(-z / Math.SQRT2);
}

/**
 * Standard-normal quantile Φ⁻¹(p) (Acklam's rational approximation, relative error
 * < 1.2e-9; agrees with scipy.stats.norm.ppf to < 1e-8 absolute on the tested grid).
 */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new Error('normalQuantile: p must be in (0, 1).');
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  );
}

/** Two-tailed normal p-value = 2·Φ(−|z|) = erfc(|z|/√2). */
export function normalTwoTailedP(z: number): number {
  if (!Number.isFinite(z)) return NaN;
  return erfc(Math.abs(z) / Math.SQRT2);
}
