/**
 * How the results page words and formats the results engine's output (#258
 * slice S3; strict review §6; medical review §2; decision 1).
 *
 * - Every number goes out as a {@link Shown}: its value with its unit, its
 *   primary interval with the method named, the other interval beside it,
 *   its n as "x of n <units>", and the unit. A number that cannot be
 *   estimated says why, and still has its n; it is never shown as 0.
 * - p-values are never 0: below the shown precision they read "p < 0.001".
 * - Verdicts come from a fixed vocabulary ({@link VERDICT_HEADLINES}), decided
 *   by the plan's target and the primary interval, and only for a version
 *   whose results may carry one (decision 1: never from an amendment made
 *   after results were seen).
 *
 * Pure module: no DOM, no storage.
 */
import type { EndpointMetric, MatchingPlan } from '../plan/plan';
import { normalQuantile } from '../stats/normal';
import { formatP, ofCount, pClause, pDigitsFor } from '../ui/format';
import type {
  AucMeasure,
  BootstrapInterval,
  McNemarSide,
  NotComputedMeasure,
  PairedAuc,
  ProportionMeasure,
  ResultUnit,
} from './engine';

/** One number as the page shows it. */
/**
 * A table of counts, the reference down and the product across (UI test 2,
 * finding 16): a yes/no study's or a cut-off's 2 × 2, as the ordinal
 * confusion table is shown. The diagonal is agreement.
 */
export interface PageTable {
  caption: string;
  /** The reference's classes, down. */
  rows: string[];
  /** The product's, across, in the same order. */
  cols: string[];
  counts: number[][];
}

export interface Shown {
  /** The point value with its unit, for example "87.5%" or "17.4 per 100 exams". */
  value: string;
  /** The primary interval, with its level and method, or why there is none. */
  interval: string;
  /** The other interval (Wilson beside the bootstrap, or the reverse), or a note; null when there is none. */
  other: string | null;
  /** The count behind the number, for example "7 of 8 reference-positive exams". */
  n: string;
  /** What one unit is: exam, slide, case or patient. */
  unit: string;
}

const MINUS = '\u2212';
const plural = (u: ResultUnit) => `${u}s`;

/** "95%" for alpha 0.05. */
export function ciLevel(alpha: number): string {
  const v = (1 - alpha) * 100;
  return `${Number.isInteger(Math.round(v * 10) / 10) ? Math.round(v) : (Math.round(v * 10) / 10).toFixed(1)}%`;
}

/** Fixed decimals, with a true minus sign and no "-0.0". */
export function fixed(v: number, digits: number, signed = false): string {
  const t = Math.abs(v).toFixed(digits);
  const zero = Number(t) === 0;
  if (v < 0 && !zero) return `${MINUS}${t}`;
  return signed && !zero ? `+${t}` : t;
}

const pct = (v: number, signed = false) => `${fixed(v * 100, 1, signed)}%`;

/** A p-value in words: "p = 0.031", "p < 0.001", never "p = 0". `below` reads the value as an upper bound. */
export function pText(p: number, alpha: number, below = false): string {
  if (below) return `p < ${p}`;
  return pClause(p, { digits: pDigitsFor(alpha) });
}

function bootName(b: BootstrapInterval, unit: ResultUnit): string {
  return `${b.resampled === 'unit' ? unit : b.resampled} bootstrap`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The value and bound format of a proportion measure. */
function proportionParts(m: ProportionMeasure): { value: (v: number) => string; bounds: (lo: number, hi: number) => string } {
  if (m.metric === 'false-alarms-per-100') {
    const tail = ` per 100 ${plural(m.unit)}`;
    return { value: (v) => `${fixed(v, 1)}${tail}`, bounds: (lo, hi) => `${fixed(lo, 1)} to ${fixed(hi, 1)}${tail}` };
  }
  if (m.metric === 'false-alarm-rate') {
    return { value: (v) => `${fixed(v, 3)} per negative ${m.unit}`, bounds: (lo, hi) => `${fixed(lo, 3)} to ${fixed(hi, 3)}` };
  }
  return { value: (v) => pct(v), bounds: (lo, hi) => `${pct(lo)} to ${pct(hi)}` };
}

function wilsonText(m: ProportionMeasure, alpha: number): string {
  const { bounds } = proportionParts(m);
  const w = m.wilson;
  if (w.low === null || w.high === null) return 'Wilson interval not estimable.';
  return `${ciLevel(alpha)} CI ${bounds(w.low, w.high)} (Wilson${w.note ? `, assumes independent ${plural(m.unit)}` : ''})`;
}

/**
 * A bootstrap interval of zero width (UI test 2, finding 2): when its two
 * limits are the same value (for example every resample finds 7 of 7), it
 * shows no spread, so it says nothing about the uncertainty. It keeps its
 * place (the plan's primary method stays first), and says so, inside its
 * method's brackets. Empty for an interval with width.
 */
export function noSpread(b: Pick<BootstrapInterval, 'low' | 'high'>): string {
  return b.low !== null && b.high !== null && b.low === b.high ? '; zero width: the resamples give no spread, so this interval does not show the uncertainty' : '';
}

function bootText(b: BootstrapInterval, unit: ResultUnit, alpha: number, bounds: (lo: number, hi: number) => string, p?: string): string {
  if (!b.estimable || b.low === null || b.high === null) return `${capital(bootName(b, unit))} not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${ciLevel(alpha)} CI ${bounds(b.low, b.high)}${p ? `, ${p}` : ''} (${bootName(b, unit)}${noSpread(b)})`;
}

/** Sensitivity, specificity, false alarms per negative unit or per 100 units. */
export function showProportion(m: ProportionMeasure, alpha: number): Shown {
  const n = ofCount(m.numerator, m.denominator, m.denominatorLabel);
  if (m.estimate === null) return { value: 'Not estimable', interval: m.reason ?? 'Not estimable.', other: null, n, unit: m.unit };
  const { value, bounds } = proportionParts(m);
  const wilson = wilsonText(m, alpha);
  const boot = bootText(m.bootstrap, m.unit, alpha, bounds);
  const bootFirst = m.primaryInterval === 'cluster-bootstrap';
  return { value: value(m.estimate), interval: bootFirst ? boot : wilson, other: bootFirst ? wilson : boot, n, unit: m.unit };
}

const auc3 = (v: number) => fixed(v, 3);
const aucBounds = (lo: number, hi: number) => `${auc3(lo)} to ${auc3(hi)}`;
const signedBounds = (lo: number, hi: number) => `${fixed(lo, 3, true)} to ${fixed(hi, 3, true)}`;
const classes = (pos: number, neg: number, unit: ResultUnit) => `${pos} reference-positive and ${neg} reference-negative ${plural(unit)}`;

/** The engine's reason for no DeLong test, without its closing sentence (the page says what it shows instead). */
function delongWhy(reason: string | null): string {
  return (reason ?? 'not computed.').replace(/ The AUCs are given without a DeLong interval or test\.$/, '');
}

/** The AUC of one product. */
export function showAuc(m: AucMeasure, alpha: number): Shown {
  const n = classes(m.positives, m.negatives, m.unit);
  if (m.estimate === null) return { value: 'Not estimable', interval: m.reason ?? 'Not estimable.', other: null, n, unit: m.unit };
  const boot = bootText(m.bootstrap, m.unit, alpha, aucBounds);
  if (!m.delong) return { value: auc3(m.estimate), interval: boot, other: `No DeLong interval: ${delongWhy(m.delongReason)}`, n, unit: m.unit };
  const delong = `${ciLevel(alpha)} CI ${aucBounds(m.delong.low, m.delong.high)} (DeLong)`;
  const delongFirst = m.primaryInterval === 'delong';
  return { value: auc3(m.estimate), interval: delongFirst ? delong : boot, other: delongFirst ? boot : delong, n, unit: m.unit };
}

/** The paired AUC difference of a vendor pair: the cluster ΔAUC and the paired DeLong test, or why it was not tested. */
export function showDeltaAuc(p: PairedAuc, alpha: number, unit: ResultUnit): Shown {
  const n = classes(p.positives, p.negatives, unit);
  if (p.difference === null || p.aucA === null || p.aucB === null) {
    return { value: 'Not estimable', interval: p.delongReason ?? 'Not estimable: both products need outputs.', other: null, n, unit };
  }
  const value = `${fixed(p.difference, 3, true)} (${auc3(p.aucA)} ${MINUS} ${auc3(p.aucB)})`;
  const b = p.bootstrap;
  const boot = bootText(b, unit, alpha, signedBounds, b.pValue === null ? undefined : pText(b.pValue, alpha, b.pBelow));
  let delong: string;
  if (!p.delong) delong = `Paired DeLong not tested: ${delongWhy(p.delongReason)}`;
  else if (p.delong.pValue === null) delong = `Paired DeLong: ${p.delongReason ?? 'no p-value.'}`;
  else delong = `${ciLevel(alpha)} CI ${signedBounds(p.delong.low, p.delong.high)}, ${pText(p.delong.pValue, alpha)} (paired DeLong)`;
  const delongFirst = p.primaryInterval === 'delong' && !!p.delong && p.delong.pValue !== null;
  return { value, interval: delongFirst ? delong : boot, other: delongFirst ? boot : delong, n, unit };
}

/** One side of the exact McNemar test: reference-positive (paired sensitivity) or reference-negative units. */
export function showMcNemar(s: McNemarSide, alpha: number, unit: ResultUnit, names: { a: string; b: string }): Shown {
  const d = s.difference;
  const diff =
    d.estimate === null || d.low === null || d.high === null
      ? `Difference ${names.a} ${MINUS} ${names.b} not estimable`
      : `Difference ${names.a} ${MINUS} ${names.b} ${pct(d.estimate, true)}, ${ciLevel(alpha)} CI ${pct(d.low, true)} to ${pct(d.high, true)} (Newcombe, paired)`;
  const mid = `Mid-p ${formatP(s.pMid, { digits: pDigitsFor(alpha) })}.`;
  return {
    value: `exact McNemar ${pText(s.pExact, alpha)}`,
    interval: diff,
    other: s.note ? `${s.note} ${mid}` : mid,
    n: `${s.n} ${s.population} ${s.n === 1 ? unit : plural(unit)}: only ${names.a} right on ${s.onlyA}, only ${names.b} right on ${s.onlyB}`,
    unit,
  };
}

// ---------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------

export type VerdictKind = 'met' | 'not-met' | 'inconclusive' | 'no-target' | 'not-estimable' | 'withheld';

/** The only verdict headlines the page ever shows (medical review §2; decision 1). */
export const VERDICT_HEADLINES: Readonly<Record<VerdictKind, string>> = {
  met: 'Met the pre-specified target',
  'not-met': 'Did not meet the pre-specified target',
  inconclusive: 'Inconclusive',
  'no-target': 'No target was set in the plan, so no verdict is given',
  'not-estimable': 'No verdict: the primary endpoint could not be estimated',
  withheld: 'No verdict: secondary analysis, plan amended after results were seen',
};

export interface Verdict {
  kind: VerdictKind;
  headline: string;
  /** The target, the interval and how they relate; null when there is nothing to compare. */
  detail: string | null;
}

const LOWER_IS_BETTER: ReadonlySet<EndpointMetric> = new Set(['false-alarm-rate', 'false-alarms-per-100']);

/**
 * About how many more units (in the measure's denominator) would give a
 * normal-approximation interval of half-width |estimate − target| if the
 * estimate stayed where it is (Buderer 1996: n = z²·p(1 − p)/W²). Null when
 * the estimate is 0 or 1 or equals the target, where the formula says nothing.
 */
export function extraNeeded(x: { estimate: number; n: number; target: number; alpha: number }): number | null {
  const p = x.estimate;
  const w = Math.abs(p - x.target);
  if (!(p > 0 && p < 1) || !(w > 0)) return null;
  const z = normalQuantile(1 - x.alpha / 2);
  return Math.max(0, Math.ceil((z * z * p * (1 - p)) / (w * w)) - x.n);
}

function targetText(metric: EndpointMetric, target: number, unit: ResultUnit): string {
  switch (metric) {
    case 'sensitivity':
      return `sensitivity at least ${pct(target)}`;
    case 'specificity':
      return `specificity at least ${pct(target)}`;
    case 'auc':
      return `AUC at least ${auc3(target)}`;
    case 'false-alarm-rate':
      return `at most ${fixed(target, 3)} false alarms per negative ${unit}`;
    case 'false-alarms-per-100':
      return `at most ${fixed(target, 1)} false alarms per 100 ${plural(unit)}`;
    default:
      return `${metric} ${fixed(target, 3)}`;
  }
}

/**
 * The verdict on the primary endpoint of one version, from its primary
 * analysis. `allowed` is the version's `verdictAllowed` (decision 1).
 */
export function verdictFor(
  m: ProportionMeasure | AucMeasure | NotComputedMeasure,
  endpoint: { metric: EndpointMetric; target: number | null },
  opts: { allowed: boolean; alpha: number },
): Verdict {
  const v = (kind: VerdictKind, detail: string | null = null): Verdict => ({ kind, headline: VERDICT_HEADLINES[kind], detail });
  if (!opts.allowed) return v('withheld');
  if (endpoint.target === null) return v('no-target');
  if (m.kind === 'not-computed') return v('not-estimable', m.reason);
  if (m.estimate === null) return v('not-estimable', m.reason);
  let lo: number | null;
  let hi: number | null;
  let method: string;
  let bounds: (a: number, b: number) => string;
  if (m.kind === 'proportion') {
    bounds = proportionParts(m).bounds;
    if (m.primaryInterval === 'wilson') {
      lo = m.wilson.low;
      hi = m.wilson.high;
      method = m.wilson.note ? `Wilson, assumes independent ${plural(m.unit)}` : 'Wilson';
    } else {
      lo = m.bootstrap.estimable ? m.bootstrap.low : null;
      hi = m.bootstrap.estimable ? m.bootstrap.high : null;
      method = bootName(m.bootstrap, m.unit);
    }
  } else {
    bounds = aucBounds;
    if (m.delong && m.primaryInterval === 'delong') {
      lo = m.delong.low;
      hi = m.delong.high;
      method = 'DeLong';
    } else {
      lo = m.bootstrap.estimable ? m.bootstrap.low : null;
      hi = m.bootstrap.estimable ? m.bootstrap.high : null;
      method = bootName(m.bootstrap, m.unit);
    }
  }
  if (lo === null || hi === null) return v('not-estimable', 'The primary interval could not be estimated.');
  const t = endpoint.target;
  const lower = LOWER_IS_BETTER.has(endpoint.metric);
  const kind: VerdictKind = lower ? (hi <= t ? 'met' : lo > t ? 'not-met' : 'inconclusive') : lo >= t ? 'met' : hi < t ? 'not-met' : 'inconclusive';
  const clause =
    kind === 'met' ? `it is at or ${lower ? 'below' : 'above'} the target` : kind === 'not-met' ? `it is ${lower ? 'above' : 'below'} the target` : 'it crosses the target';
  let detail = `Target: ${targetText(endpoint.metric, t, m.unit)}. The ${ciLevel(opts.alpha)} interval is ${bounds(lo, hi)} (${method}): ${clause}.`;
  if (kind === 'inconclusive' && m.kind === 'proportion' && m.scale === 1) {
    const more = extraNeeded({ estimate: m.estimate, n: m.denominator, target: t, alpha: opts.alpha });
    if (more !== null && more > 0) {
      detail += ` About ${more} more ${m.denominatorLabel} would be needed for an interval of ±${fixed(Math.abs(m.estimate - t) * 100, 1)} points, if the estimate stayed at ${pct(m.estimate)} (normal approximation).`;
    }
  }
  return v(kind, detail);
}

// ---------------------------------------------------------------------------
// Matching tolerance
// ---------------------------------------------------------------------------

const UNIT_WORDS: Record<MatchingPlan['unit'], string> = { ratio: '', mm: 'mm', um: 'µm', px: 'px' };
const MPP_SOURCE: Record<NonNullable<MatchingPlan['mpp']>['source'], string> = {
  file: 'from the slide file',
  sidecar: 'from a sidecar file',
  manual: 'entered by hand',
};

/** The plan's matching rule in one or two sentences, for the results page. */
export function toleranceText(m: MatchingPlan): string {
  const u = UNIT_WORDS[m.unit];
  const mpp = m.mpp ? ` (${m.mpp.x} × ${m.mpp.y} µm per pixel, ${MPP_SOURCE[m.mpp.source]})` : '';
  const rule = {
    iou: `their IoU is at least ${m.threshold}`,
    'centre-in-box': 'its centre lies inside the reference box',
    'centre-distance': `their centres are at most ${m.threshold} ${u} apart`,
    'point-in-dilated-polygon': `its point lies inside the reference outline grown by ${m.threshold} ${u}`,
  }[m.criterion];
  const how = m.assignment === 'greedy-score' ? 'Marks are matched greedily by score' : 'Marks are matched to give the most matches';
  const dup = m.duplicates === 'false-alarm' ? 'counts as a false alarm' : 'is ignored';
  return `A mark matches a reference finding when ${rule}${mpp}. ${how}; a second mark on a matched finding ${dup}.`;
}
