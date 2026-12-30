/**
 * Wording of the detection metrics for the results page (#258 H1, on S3's
 * page model): each number with its unit, its primary interval and method
 * (the cluster bootstrap), the other interval or method beside it, and its n.
 *
 * Pure module.
 */
import type { CountAgreement, DetectionAnalysis, DetectionRate, FrocResult, MethodInterval } from './detection';
import type { BootstrapInterval } from './engine';
import { noSpread, type Shown } from './format';

const MINUS = '\u2212';

function fixed(v: number, digits: number): string {
  const t = Math.abs(v).toFixed(digits);
  return v < 0 && Number(t) !== 0 ? `${MINUS}${t}` : t;
}

function level(alpha: number): string {
  const v = Math.round((1 - alpha) * 1000) / 10;
  return `${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)}%`;
}

const pct = (v: number) => `${fixed(v * 100, 1)}%`;
const resampledWords = (b: BootstrapInterval) => (b.resampled === 'patient' ? 'patient bootstrap' : 'slide bootstrap');

function boot(b: BootstrapInterval, f: (v: number) => string): string {
  if (!b.estimable || b.low === null || b.high === null) return `Bootstrap not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${level(b.alpha)} CI ${f(b.low)} to ${f(b.high)} (${resampledWords(b)}, B = ${b.B}, seed ${b.seed}${noSpread(b)})`;
}

const METHOD: Record<MethodInterval['method'], string> = {
  'student-t': 'Student t',
  'bland-altman-1999': 'Bland & Altman 1999',
  'fisher-z-lin': 'Fisher z, Lin’s SE',
  'garwood-exact-poisson': 'Garwood exact Poisson, a check',
  'f-mcgraw-wong': 'F-based, McGraw & Wong',
  'asymptotic-kappa': 'asymptotic, Fleiss, Cohen & Everitt',
  'gwet-linearised': 'Gwet linearised',
  wilson: 'Wilson',
};

function method(i: MethodInterval | null, alpha: number, f: (v: number) => string, why: string): string {
  if (!i || i.low === null || i.high === null) return why;
  return `${level(alpha)} CI ${f(i.low)} to ${f(i.high)} (${METHOD[i.method]})`;
}

/** A finding sensitivity or a false-positive rate (also a cell class's, #288 E5): the bootstrap first, Garwood and the median beside it. */
export function showDetectionRate(m: DetectionRate, alpha: number): Shown {
  const isSe = m.metric === 'finding-sensitivity';
  const n = isSe
    ? `${m.numerator} of ${m.denominator} reference objects, on ${m.n} slides`
    : m.metric === 'false-positives-per-slide'
      ? `${m.numerator} false positives on ${m.n} slides`
      : `${m.numerator} false positives in ${fixed(m.denominator, 2)} ${m.denominatorLabel}, on ${m.n} slides`;
  if (m.estimate === null) return { value: 'Not estimable', interval: m.reason ?? 'Not estimable.', other: null, n, unit: m.unit };
  const f = isSe ? pct : (v: number) => fixed(v, 3);
  const value = isSe ? pct(m.estimate) : `${fixed(m.estimate, 3)} ${m.unit}`;
  const other = m.poisson
    ? `${method(m.poisson, alpha, f, 'No Poisson interval.')}${m.perSlideMedian !== null ? `; per-slide median ${fixed(m.perSlideMedian, 3)}` : ''}`
    : null;
  return { value, interval: boot(m.bootstrap, f), other, n, unit: m.unit };
}

function froc(f: FrocResult): Shown {
  const n = `${f.regions} reference objects and ${f.falsePositives} false positives over all thresholds, on ${f.n} slides`;
  const rates = f.rates.map(String).join(', ');
  if (f.score === null || !f.sensitivities) return { value: 'Not estimable', interval: f.reason ?? 'Not estimable.', other: null, n, unit: f.fpUnit };
  return {
    value: `${fixed(f.score, 3)} (mean sensitivity at ${rates} ${f.fpUnit}, ${f.reader} reader)`,
    interval: boot(f.bootstrap, (v) => fixed(v, 3)),
    other: `Sensitivity at each rate: ${f.sensitivities.map(pct).join(', ')}`,
    n,
    unit: f.fpUnit,
  };
}

function agreement(c: CountAgreement, alpha: number): { id: string; label: string; shown: Shown }[] {
  const n = `${c.n} slides`;
  const d = (v: number) => fixed(v, c.scale === 'log' ? 3 : 2);
  const why = c.reason ?? 'Needs at least 3 slides.';
  const part = (x: CountAgreement['bias'], label: string, id: string) => ({
    id,
    label,
    shown:
      x.estimate === null
        ? { value: 'Not estimable', interval: why, other: null, n, unit: c.differenceUnit }
        : {
            value: `${d(x.estimate)} ${c.differenceUnit}${c.ratio ? ` (ratio ${fixed(Math.exp(x.estimate), 3)})` : ''}`,
            interval: boot(x.bootstrap, d),
            other: method(x.interval, alpha, d, 'No analytic interval below 3 slides.'),
            n,
            unit: c.differenceUnit,
          },
  });
  const cc = c.ccc;
  return [
    part(c.bias, 'Bias (product − reference)', 'count-bias'),
    part(c.loaLow, 'Lower limit of agreement', 'count-loa-low'),
    part(c.loaHigh, 'Upper limit of agreement', 'count-loa-high'),
    {
      id: 'count-ccc',
      label: 'Lin’s concordance (CCC)',
      shown:
        cc.estimate === null
          ? { value: 'Not estimable', interval: cc.reason ?? 'Not estimable.', other: null, n, unit: c.unit }
          : { value: fixed(cc.estimate, 3), interval: boot(cc.bootstrap, (v) => fixed(v, 3)), other: method(cc.interval, alpha, (v) => fixed(v, 3), cc.reason ?? 'No Fisher-z interval.'), n, unit: c.unit },
    },
  ];
}

/** The page measures of one detection analysis, in a fixed order. */
export function detectionMeasures(a: DetectionAnalysis, productId: string, alpha: number): { id: string; label: string; shown: Shown }[] {
  const id = (m: string) => `${productId}:${a.failureRule}:${m}`;
  const out = [a.findingSensitivity, a.falsePositivesPerSlide, a.falsePositivesPerArea]
    .filter((m): m is DetectionRate => m !== null)
    .map((m) => ({ id: id(m.metric), label: m.label, shown: showDetectionRate(m, alpha) }));
  if (a.froc) out.push({ id: id('froc'), label: 'FROC score', shown: froc(a.froc) });
  if (a.counts) for (const m of agreement(a.counts, alpha)) out.push({ ...m, id: id(m.id) });
  return out;
}
