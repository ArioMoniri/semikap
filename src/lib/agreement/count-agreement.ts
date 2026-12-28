/**
 * Agreement of counts per slide or ROI: reference objects against product
 * findings (#258 H1, sprint-patho-eval §4.5). The difference is product −
 * reference, as in plots/agreement.ts.
 *
 * - {@link limitsOfAgreement}: Bland & Altman (1986) bias and limits of
 *   agreement bias ± z·SD (z the 1 − α/2 normal quantile), with intervals:
 *   for the bias the Student-t interval bias ± t·SD/√n, and for each limit
 *   Bland & Altman (1999, Stat Methods Med Res 8:135) limit ± t·SD·√(1/n +
 *   z²/(2(n − 1))), t on n − 1 degrees of freedom. `log` takes differences
 *   of log(count + 0.5), for counts that span orders of magnitude; exp of
 *   the bias and limits is then a ratio.
 * - {@link linCcc}: Lin's (1989, Biometrics 45:255) concordance correlation
 *   coefficient ρc = 2·s_xy / (s_x² + s_y² + (x̄ − ȳ)²), with 1/n moments as
 *   Lin defines them. {@link linCccInterval} adds the Fisher-z interval with
 *   Lin's standard error (with the 2000 correction, Biometrics 56:324-325).
 *
 * A value that cannot be estimated is NaN (an interval: null), never 0.
 * Pure module.
 */
import { normalQuantile } from '../stats/normal';
import { studentTQuantile } from '../stats/paired-t';

export interface LimitsOfAgreement {
  n: number;
  /** Mean of the differences. */
  bias: number;
  /** Standard deviation of the differences (n − 1). NaN below 2 pairs. */
  sd: number;
  /** The normal quantile the limits use. */
  z: number;
  loaLow: number;
  loaHigh: number;
  /** Student-t interval of the bias; null below 2 pairs. */
  biasCi: [number, number] | null;
  /** Bland & Altman (1999) intervals of the limits; null below 3 pairs. */
  loaLowCi: [number, number] | null;
  loaHighCi: [number, number] | null;
}

function differences(ref: readonly number[], prod: readonly number[], scale: 'linear' | 'log'): number[] {
  if (ref.length !== prod.length) throw new Error('Count agreement needs one product count per reference count.');
  return ref.map((r, i) => (scale === 'linear' ? prod[i]! - r : Math.log(prod[i]! + 0.5) - Math.log(r + 0.5)));
}

/** Bland-Altman bias, limits and their (1 − α) intervals. */
export function limitsOfAgreement(ref: readonly number[], prod: readonly number[], alpha: number, scale: 'linear' | 'log'): LimitsOfAgreement {
  const d = differences(ref, prod, scale);
  const n = d.length;
  const z = normalQuantile(1 - alpha / 2);
  let sum = 0;
  for (const v of d) sum += v;
  const bias = n === 0 ? NaN : sum / n;
  let sq = 0;
  for (const v of d) sq += (v - bias) * (v - bias);
  const sd = n < 2 ? NaN : Math.sqrt(sq / (n - 1));
  const loaLow = bias - z * sd;
  const loaHigh = bias + z * sd;
  let biasCi: [number, number] | null = null;
  let loaLowCi: [number, number] | null = null;
  let loaHighCi: [number, number] | null = null;
  if (n >= 2) {
    const t = studentTQuantile(1 - alpha / 2, n - 1);
    const seBias = sd / Math.sqrt(n);
    biasCi = [bias - t * seBias, bias + t * seBias];
    if (n >= 3) {
      const seLoa = sd * Math.sqrt(1 / n + (z * z) / (2 * (n - 1)));
      loaLowCi = [loaLow - t * seLoa, loaLow + t * seLoa];
      loaHighCi = [loaHigh - t * seLoa, loaHigh + t * seLoa];
    }
  }
  return { n, bias, sd, z, loaLow, loaHigh, biasCi, loaLowCi, loaHighCi };
}

interface Moments {
  n: number;
  mx: number;
  my: number;
  sx2: number;
  sy2: number;
  sxy: number;
}

function moments(x: readonly number[], y: readonly number[]): Moments {
  if (x.length !== y.length) throw new Error('Lin’s CCC needs pairs.');
  const n = x.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i]!;
    sy += y[i]!;
  }
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i]! - mx;
    const b = y[i]! - my;
    xx += a * a;
    yy += b * b;
    xy += a * b;
  }
  return { n, mx, my, sx2: xx / n, sy2: yy / n, sxy: xy / n };
}

function cccOf(m: Moments): number {
  const den = m.sx2 + m.sy2 + (m.mx - m.my) * (m.mx - m.my);
  return m.n === 0 || den === 0 ? NaN : (2 * m.sxy) / den;
}

/** Lin's concordance correlation coefficient; NaN with no pairs or when both sides are one same constant. */
export function linCcc(x: readonly number[], y: readonly number[]): number {
  return cccOf(moments(x, y));
}

/**
 * Lin's CCC with its Fisher-z (1 − α) interval. The bounds are NaN below 3
 * pairs, when a side does not vary (Pearson's r, which the standard error
 * needs, is undefined), and when ρc is ±1 (z is infinite).
 */
export function linCccInterval(x: readonly number[], y: readonly number[], alpha: number): { estimate: number; pearson: number; low: number; high: number } {
  const m = moments(x, y);
  const p = cccOf(m);
  const r = m.sx2 > 0 && m.sy2 > 0 ? m.sxy / Math.sqrt(m.sx2 * m.sy2) : NaN;
  const out = { estimate: p, pearson: r, low: NaN, high: NaN };
  if (m.n < 3 || !Number.isFinite(p) || !Number.isFinite(r) || r === 0 || Math.abs(p) >= 1) return out;
  const u = (m.my - m.mx) / Math.pow(m.sx2 * m.sy2, 0.25);
  const v =
    ((1 - r * r) * p * p * (1 - p * p)) / (r * r) + (2 * p * p * p * (1 - p) * u * u) / r - (p * p * p * p * u * u * u * u) / (2 * r * r);
  const sep = Math.sqrt(v / (m.n - 2));
  const se = sep / (1 - p * p);
  const zt = Math.atanh(p);
  const q = normalQuantile(1 - alpha / 2);
  if (!Number.isFinite(se)) return out;
  return { ...out, low: Math.tanh(zt - q * se), high: Math.tanh(zt + q * se) };
}
