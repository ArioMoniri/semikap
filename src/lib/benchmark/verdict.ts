/**
 * The verdict sentence (UX spec §5 Level 0, §9.1 rule 3): one chip and one
 * plain sentence from the paired comparison the app has already computed.
 *
 * The unit. When some patient has several of the shared cases, the paired
 * leaderboard tests each patient's mean difference (df = patients − 1) and the
 * verdict reads that test: cases of one patient are correlated, so counting
 * them as independent overstates the evidence. Otherwise the unit is the case.
 *
 * Chips, in order, for one measure:
 *
 *  1. Too few cases: fewer than {@link MIN_VERDICT_UNITS} units (patients when
 *     clustered, else paired cases), or no test ran. The t-test runs from 2 units
 *     and stays in the details; below 10 its interval rests on normality that so
 *     few differences cannot show, and the exact Wilcoxon signed-rank test cannot
 *     reach p < 0.05 two-sided before 6.
 *  2. Not comparable: a distance measure (HD95, ASSD) has no value for a model on
 *     some cases (an empty prediction has no boundary), and those cases are more
 *     than 10% of the pair's cases, or at least 2 and mostly one model's. Leaving
 *     them out would judge the failing model on its successes only.
 *  3. Equivalent within margin: a margin is set, it is narrower than the measure's
 *     whole range, and the TOST (1 − 2α) interval lies strictly inside ±margin. A
 *     non-significant p never counts as equivalence. When the models also differ
 *     clearly, the sentence names the better one "but by less than the margin".
 *  4. Clear difference: the adjusted p (Holm or BH, as chosen) is below α. The
 *     interval printed is the t interval at level 1 − α·p/p_adj, which lies
 *     between 1 − α and the Bonferroni 1 − α/m and excludes 0 exactly when the
 *     adjusted p is below α, so the interval and the decision always agree.
 *  5. No clear difference otherwise. Never "the same". The correction is named
 *     only when the unadjusted p was below α and the adjusted one is not.
 *
 * Several measures: the first is the primary one (the metric selected in the
 * comparison) and sets the chip. The others are context: when they disagree
 * the sentence says so ("A is better on overlap; no clear difference on
 * boundary error"), and the notes say they are not corrected for testing
 * several measures. A margin is in the primary measure's unit, so it is never
 * applied to the others.
 *
 * Pure: no React, no store. Tests: tests/verdict.test.ts.
 */

import { betterOf, studentTQuantile, type Adjustment, type Leaderboard, type PairComparison } from '../stats/paired-t';
import { count, pClause, pDigitsFor } from '../ui/format';

export type VerdictChip = 'clear' | 'none' | 'equivalent' | 'too-few' | 'not-comparable';

/** The chip's visible text (spec §9.1 rule 3, plus a caveat chip). Never colour alone. */
export const CHIP_LABEL: Record<VerdictChip, string> = {
  clear: 'Clear difference',
  none: 'No clear difference',
  equivalent: 'Equivalent within margin',
  'too-few': 'Too few cases',
  'not-comparable': 'Not comparable',
};

/** Fewest independent units (patients, or cases) a verdict is given for (rule 1). */
export const MIN_VERDICT_UNITS = 10;

/** Longest verdict sentence and "How we decided" line (one line of text). */
export const MAX_SENTENCE = 120;

/** Share of a pair's cases a distance measure may lose to failures before it is not comparable. */
const MAX_FAILED_SHARE = 0.1;

/** How a measure is named and printed in a sentence. */
export interface MetricInfo {
  key: string;
  /** Name experts scan for, printed before the number: "Dice", "HD95". Empty: the plain name already says it. */
  technical: string;
  /** Plain words for "no clear difference in …": "overlap", "boundary error". */
  plain: string;
  /** What the better model does, after its name: "overlaps the reference better". */
  betterPhrase: string;
  unit?: string;
  higherIsBetter: boolean;
  /** Fewest decimals printed; more are added when the interval is narrow. */
  decimals: number;
  /** Possible values, when bounded (Dice 0 to 1). A margin as wide as the range is meaningless. */
  range?: readonly [number, number];
  /** A distance: no value means the model found no boundary (an empty prediction), a failure. */
  distance?: boolean;
}

const BUILTIN: Record<string, Omit<MetricInfo, 'key' | 'higherIsBetter'>> = {
  dice: { technical: 'Dice', plain: 'overlap', betterPhrase: 'overlaps the reference better', decimals: 2, range: [0, 1] },
  iou: { technical: 'IoU', plain: 'strict overlap', betterPhrase: 'overlaps the reference better', decimals: 2, range: [0, 1] },
  hd95: {
    technical: 'HD95',
    plain: 'boundary error',
    betterPhrase: 'has a smaller boundary error',
    unit: 'mm',
    decimals: 1,
    distance: true,
  },
  assd: {
    technical: 'ASSD',
    plain: 'average boundary error',
    betterPhrase: 'has a smaller average boundary error',
    unit: 'mm',
    decimals: 1,
    distance: true,
  },
  brier: {
    technical: 'Brier',
    plain: 'probability error',
    betterPhrase: 'gives more accurate probabilities',
    decimals: 3,
    range: [0, 1],
  },
};

/**
 * Sentence names for a comparison metric key. Built-in keys get plain words;
 * anything else (foundation-model metrics "fm:…") uses its display label.
 */
export function metricInfo(key: string, label: string, higherIsBetter: boolean): MetricInfo {
  const b = BUILTIN[key];
  if (b) return { key, higherIsBetter, ...b };
  return {
    key,
    technical: '',
    plain: label,
    betterPhrase: `scores ${higherIsBetter ? 'higher' : 'lower'} on ${label}`,
    higherIsBetter,
    decimals: 2,
  };
}

/** One measure's comparison of two models, difference = a − b, on the inference unit. */
export interface MetricEvidence {
  metric: MetricInfo;
  /** Printed names. */
  a: string;
  b: string;
  /** Model ids. */
  aId: string;
  bId: string;
  /** Paired cases. */
  n: number;
  /** 'patient' when some patient has several cases: the test runs on patient means. */
  unit: 'case' | 'patient';
  /** Independent units: patients, or cases. */
  units: number;
  /** Means and difference on the inference unit (patient means weight patients equally). */
  meanA: number;
  meanB: number;
  meanDiff: number;
  /** t interval matched to the correction (see rule 4). */
  ciLow: number;
  ciHigh: number;
  /** 0.95 for α = 0.05 and one comparison; up to 1 − α/m with m comparisons. */
  ciLevel: number;
  /** The app's significance call: adjusted two-sided p < α. */
  significant: boolean;
  /** Adjusted two-sided p (equals pRaw for a family of 1). */
  p: number;
  /** Unadjusted two-sided p. */
  pRaw: number;
  alpha: number;
  correction: Adjustment;
  /** Comparisons in the adjusted family. */
  family: number;
  /** Set only when an equivalence margin is configured. */
  equivalence?: {
    margin: number;
    ciLow: number;
    ciHigh: number;
    ciLevel: number;
    equivalent: boolean;
    /** Not tested: the margin is as wide as the measure's whole range. */
    beyondRange?: boolean;
  };
  /** Largest |A − B| over the paired cases. */
  maxAbsDiff: number;
  /** Cases left out of the pair: scored by one model only, or with no value (failed) for a model. */
  dropped: { onlyA: number; onlyB: number; failed: number; failedA: number; failedB: number };
  /** Why no test ran, when it did not. */
  reason?: string;
}

export interface MetricVerdict {
  metric: MetricInfo;
  chip: VerdictChip;
  sentence: string;
  /** Printed name of the better model, for a clear difference (also when equivalent). */
  better?: string;
  /** Model id of the better model. */
  betterId?: string;
  /** Clear before the multiplicity correction, not after it. */
  lostToCorrection?: boolean;
  /** Whether this measure decides the verdict or is context. */
  role: 'primary' | 'context';
  evidence: MetricEvidence;
}

export interface Verdict {
  chip: VerdictChip;
  sentence: string;
  /** "How we decided", one line (≤ 120 characters). */
  detail: string;
  /** More on how we decided: caveats, dropped cases, the interval, the margin. */
  notes: string[];
  /** The primary measure first. */
  perMetric: MetricVerdict[];
  /** Whether the other measures disagree with the primary one. */
  mixed: boolean;
}

// --- number formatting ------------------------------------------------------

const MINUS = '−';

function roundTo(v: number, d: number): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

/** "+0.04", "−2.3", "0.00" (never "−0.00" or "+0.00"). */
export function signed(v: number, d: number): string {
  const r = roundTo(v, d);
  if (r === 0) return (0).toFixed(d);
  return `${r > 0 ? '+' : MINUS}${Math.abs(r).toFixed(d)}`;
}

/** "95% CI" for 0.95, "97.5% CI" for 0.975 (as the detailed results print it). */
export function ciLabel(level: number): string {
  return `${Number((level * 100).toFixed(2))}% CI`;
}

/**
 * Decimals for a difference and its interval: the metric's own, or two
 * significant figures of the interval's half-width when that needs more (at most 4),
 * and enough that an interval excluding 0 never prints a bound of 0. At most 6.
 */
export function decimalsFor(base: number, low: number, high: number, excludesZero: boolean): number {
  let d = base;
  const half = (high - low) / 2;
  // A half-width at rounding-noise level (constant differences) is treated as 0.
  const noise = 1e-9 * Math.max(1, Math.abs(low), Math.abs(high));
  // Two significant figures of the half-width: 0.0084 → 3 decimals, 0.1 → 2, 0.59 → 1.
  if (Number.isFinite(half) && half > noise) d = Math.max(d, Math.min(4, Math.floor(-Math.log10(half)) + 1));
  if (excludesZero) {
    const near = low > 0 ? low : high;
    while (d < 6 && roundTo(near, d) === 0) d++;
  }
  return d;
}

function unitSuffix(m: MetricInfo): string {
  return m.unit ? ` ${m.unit}` : '';
}

function numberLead(m: MetricInfo): string {
  return m.technical ? `${m.technical} ` : '';
}

/** Shorten a model name for a sentence that would be too long. */
function clip(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 1)}…`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The first candidate that fits, else the last one cut to fit. */
function firstThatFits(candidates: readonly string[]): string {
  const fit = candidates.find((c) => c.length <= MAX_SENTENCE);
  if (fit) return fit;
  const last = candidates[candidates.length - 1]!;
  return `${last.slice(0, MAX_SENTENCE - 1)}…`;
}

/** Names at full length, then cut to 24 and 14 characters. */
function withNames(a: string, b: string, build: (a: string, b: string) => string[]): string[] {
  return [24, 14].reduce((acc, max) => [...acc, ...build(clip(a, max), clip(b, max))], build(a, b));
}

function finite(...v: number[]): boolean {
  return v.every((x) => Number.isFinite(x));
}

/** "8 patients (24 cases)" or "9 paired cases". */
function unitsText(e: MetricEvidence): string {
  return e.unit === 'patient' ? `${count(e.units, 'patient')} (${count(e.n, 'case')})` : count(e.n, 'paired case');
}

/** "24 cases" or "18 patients, 24 cases" (for the end of a sentence). */
function casesText(e: MetricEvidence): string {
  return e.unit === 'patient' ? `${count(e.units, 'patient')}, ${count(e.n, 'case')}` : count(e.n, 'case');
}

/** "24 cases" or "18 patients": the inference unit only, for a sentence that is too long. */
function unitsShort(e: MetricEvidence): string {
  return e.unit === 'patient' ? count(e.units, 'patient') : count(e.n, 'case');
}

/** Failures of a distance measure that make the comparison unfair (rule 2), or null. */
function failureCaveat(e: MetricEvidence): { who: string | null; failed: number; total: number } | null {
  const { failed, failedA, failedB } = e.dropped;
  if (!e.metric.distance || failed === 0) return null;
  const total = e.n + failed;
  const oneSided = failed >= 2 && (failedA >= 3 * failedB || failedB >= 3 * failedA);
  if (failed / total <= MAX_FAILED_SHARE && !oneSided) return null;
  const who = failedA >= 3 * failedB ? e.a : failedB >= 3 * failedA ? e.b : null;
  return { who, failed, total };
}

// --- one measure ------------------------------------------------------------

function tooFew(e: MetricEvidence, why: string): Omit<MetricVerdict, 'role'> {
  const m = e.metric;
  return {
    metric: m,
    chip: 'too-few',
    sentence: firstThatFits([`Too few cases to judge ${m.plain}: ${why}.`, `Too few cases to judge ${m.plain}.`]),
    evidence: e,
  };
}

/** The chip and sentence for one measure (role "primary"; {@link verdict} marks context). */
export function metricVerdict(e: MetricEvidence): MetricVerdict {
  return { role: 'primary', ...judge(e) };
}

function judge(e: MetricEvidence): Omit<MetricVerdict, 'role'> {
  const m = e.metric;
  if (e.units < 2 || !finite(e.meanDiff, e.ciLow, e.ciHigh)) {
    if (e.unit === 'patient' && e.units < 2) return tooFew(e, `all ${count(e.n, 'case')} come from 1 patient`);
    if (e.n < 2) return tooFew(e, `the models share ${count(e.n, 'case')}`);
    return tooFew(e, 'no interval could be computed');
  }
  if (e.units < MIN_VERDICT_UNITS) {
    return tooFew(e, `${unitsText(e)}; a verdict needs at least ${MIN_VERDICT_UNITS}`);
  }

  const caveat = failureCaveat(e);
  if (caveat) {
    const of = `${caveat.failed} of ${caveat.total} cases`;
    return {
      metric: m,
      chip: 'not-comparable',
      sentence: firstThatFits([
        ...(caveat.who
          ? withNames(caveat.who, '', (w) => [`Not comparable on ${m.plain}: ${w} has no boundary on ${of} (empty prediction).`])
          : []),
        `Not comparable on ${m.plain}: no boundary on ${of} (empty prediction).`,
        `Not comparable on ${m.plain}: values missing on ${of}.`,
      ]),
      evidence: e,
    };
  }

  const excludesZero = e.ciLow > 0 || e.ciHigh < 0;
  const clear = excludesZero && e.significant;
  const aHigher = e.meanDiff > 0;
  const aBetter = m.higherIsBetter ? aHigher : !aHigher;
  const better = aBetter ? e.a : e.b;
  const betterId = aBetter ? e.aId : e.bId;
  const worse = aBetter ? e.b : e.a;

  const eq = e.equivalence;
  if (eq && eq.margin > 0 && !eq.beyondRange && finite(eq.ciLow, eq.ciHigh)) {
    const equivalent = eq.equivalent && eq.ciLow > -eq.margin && eq.ciHigh < eq.margin;
    if (equivalent) {
      const margin = `±${eq.margin}${unitSuffix(m)}`;
      if (clear) {
        // Equivalent and clearly different: say both, and name the better model.
        const diff = aBetter ? e.meanDiff : -e.meanDiff;
        const d = decimalsFor(m.decimals, e.ciLow, e.ciHigh, true);
        const num = `${numberLead(m)}${signed(diff, d)}${unitSuffix(m)}`;
        return {
          metric: m,
          chip: 'equivalent',
          better,
          betterId,
          sentence: firstThatFits(
            withNames(better, worse, (x) => [
              `${x} ${m.betterPhrase} (${num}), but by less than the ${margin} margin.`,
              `${x} ${m.betterPhrase}, but by less than the ${margin} margin.`,
            ]),
          ),
          evidence: e,
        };
      }
      const d = decimalsFor(m.decimals, eq.ciLow, eq.ciHigh, false);
      const nums = `${numberLead(m)}${signed(e.meanDiff, d)}${unitSuffix(m)} (${ciLabel(eq.ciLevel)} ${signed(eq.ciLow, d)} to ${signed(eq.ciHigh, d)})`;
      return {
        metric: m,
        chip: 'equivalent',
        sentence: firstThatFits([
          ...withNames(e.a, e.b, (a, b) => [`${a} and ${b} are equivalent within ${margin} on ${m.plain}: ${nums}, ${casesText(e)}.`]),
          `Equivalent within ${margin} on ${m.plain}: ${nums}, ${casesText(e)}.`,
          `Equivalent within ${margin} on ${m.plain}: ${nums}.`,
        ]),
        evidence: e,
      };
    }
  }

  if (clear) {
    // Printed as better − worse: positive for higher-is-better, negative for lower-is-better.
    const diff = aBetter ? e.meanDiff : -e.meanDiff;
    const lo = aBetter ? e.ciLow : -e.ciHigh;
    const hi = aBetter ? e.ciHigh : -e.ciLow;
    const d = decimalsFor(m.decimals, lo, hi, true);
    const nums = `${numberLead(m)}${signed(diff, d)}${unitSuffix(m)} (${ciLabel(e.ciLevel)} ${signed(lo, d)} to ${signed(hi, d)})`;
    return {
      metric: m,
      chip: 'clear',
      better,
      betterId,
      sentence: firstThatFits(
        withNames(better, worse, (x, y) => [
          `${x} ${m.betterPhrase} than ${y}: ${nums} across ${casesText(e)}.`,
          `${x} ${m.betterPhrase} than ${y}: ${nums} across ${unitsShort(e)}.`,
          `${x} ${m.betterPhrase} than ${y}: ${nums}.`,
          `${x} ${m.betterPhrase}: ${nums} across ${unitsShort(e)}.`,
          `${x} ${m.betterPhrase}: ${nums}.`,
        ]),
      ),
      evidence: e,
    };
  }

  const d = decimalsFor(m.decimals, e.ciLow, e.ciHigh, false);
  const nums = `${numberLead(m)}${signed(e.meanDiff, d)}${unitSuffix(m)}, ${ciLabel(e.ciLevel)} ${signed(e.ciLow, d)} to ${signed(e.ciHigh, d)}, ${casesText(e)}`;
  const lostToCorrection = e.pRaw < e.alpha && !e.significant && e.family > 1 && e.correction !== 'none';
  const after = lostToCorrection ? ` after correcting for ${e.family} comparisons` : '';
  return {
    metric: m,
    chip: 'none',
    ...(lostToCorrection ? { lostToCorrection } : {}),
    sentence: firstThatFits([
      ...withNames(e.a, e.b, (a, b) => [`No clear difference in ${m.plain} between ${a} and ${b}${after} (${nums}).`]),
      `No clear difference in ${m.plain}${after} (${nums}).`,
      `No clear difference in ${m.plain}${after}.`,
    ]),
    evidence: e,
  };
}

// --- several measures ---------------------------------------------------------

/**
 * "better:<model>", "equivalent:<margin>" or "no-difference"; too-few and
 * not-comparable measures have no outcome. Measures with the same outcome agree.
 * Equivalent but clearly better (by less than the margin) counts as better.
 */
function outcome(v: MetricVerdict): string | null {
  if (v.chip === 'too-few' || v.chip === 'not-comparable') return null;
  if (v.better !== undefined) return `better:${v.better}`;
  if (v.chip === 'equivalent') return `equivalent:±${v.evidence.equivalence!.margin}${unitSuffix(v.metric)}`;
  return 'no-difference';
}

function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

function mixedSentence(verdicts: readonly MetricVerdict[]): string {
  const groups = new Map<string, string[]>();
  for (const v of verdicts) {
    const o = outcome(v);
    if (o === null) continue;
    groups.set(o, [...(groups.get(o) ?? []), v.metric.plain]);
  }
  const part = (o: string, plains: readonly string[], clipTo?: number) => {
    if (o === 'no-difference') return `no clear difference on ${joinAnd(plains)}`;
    if (o.startsWith('equivalent:')) return `equivalent within ${o.slice('equivalent:'.length)} on ${joinAnd(plains)}`;
    const name = o.slice('better:'.length);
    return `${clipTo ? clip(name, clipTo) : name} is better on ${joinAnd(plains)}`;
  };
  const entries = [...groups.entries()];
  const full = (clipTo?: number) => capitalize(`${entries.map(([o, p]) => part(o, p, clipTo)).join('; ')}.`);
  const [o0, p0] = entries[0]!;
  const others = entries.reduce((n, [, p]) => n + p.length, 0) - p0.length;
  const short = (clipTo?: number) =>
    capitalize(`${part(o0, p0, clipTo)}; results differ on ${count(others, 'other measure')}.`);
  return firstThatFits([full(), full(24), short(), short(24), short(14)]);
}

function correctionText(e: MetricEvidence, short = false): string {
  if (e.family <= 1) return '';
  if (e.correction === 'none') return `no correction for ${e.family} comparisons`;
  const name = e.correction === 'holm' ? 'Holm' : short ? 'BH' : 'Benjamini–Hochberg';
  return `${name} correction for ${e.family} comparisons`;
}

/** "How we decided" in one line of at most 120 characters. */
function decidedLine(e: MetricEvidence): string {
  if (e.units < 2 || !finite(e.meanDiff, e.ciLow, e.ciHigh)) {
    return firstThatFits([e.reason ? `No paired test ran: ${e.reason}` : 'No paired test ran.', 'No paired test ran.']);
  }
  const on =
    e.unit === 'patient'
      ? `Paired t-test on ${count(e.units, 'patient')}' mean differences (${count(e.n, 'case')})`
      : `Paired t-test on the same ${count(e.n, 'case')}`;
  const alpha = `α\u00a0${e.alpha}`;
  const p = pClause(e.p, { digits: pDigitsFor(e.alpha) });
  const corr = correctionText(e);
  const corrShort = correctionText(e, true);
  const join = (...parts: string[]) => `${parts.filter(Boolean).join(', ')}.`;
  return firstThatFits([join(on, corr, p, alpha), join(on, corrShort, p, alpha), join(on, corr, alpha), join(on, corrShort, alpha)]);
}

function droppedNotes(e: MetricEvidence): string[] {
  const out: string[] = [];
  const { onlyA, onlyB, failed, failedA, failedB } = e.dropped;
  if (failed > 0) {
    const whose = [failedA > 0 ? `${e.a} on ${count(failedA, 'case')}` : '', failedB > 0 ? `${e.b} on ${count(failedB, 'case')}` : '']
      .filter(Boolean)
      .join(', ');
    out.push(
      e.metric.distance
        ? `${count(failed, 'case')} left out of ${e.metric.plain}: no boundary for ${whose} (empty prediction).`
        : `${count(failed, 'case')} left out of ${e.metric.plain}: no value for ${whose}.`,
    );
  }
  if (onlyA + onlyB > 0) out.push(`${count(onlyA + onlyB, 'case')} scored by only one of the two models left out.`);
  return out;
}

/** Notes for the primary measure, then dropped cases of the context measures. */
function notesFor(primary: MetricVerdict, context: readonly MetricVerdict[]): string[] {
  const e = primary.evidence;
  const notes: string[] = [];
  const ran = e.units >= 2 && finite(e.meanDiff, e.ciLow, e.ciHigh);
  notes.push(...droppedNotes(e));
  if (ran) {
    if (e.unit === 'patient') {
      notes.push('Cases of one patient are correlated, so each patient counts once; means weight patients equally.');
    }
    if (Math.abs(e.ciLevel - (1 - e.alpha)) > 1e-9) {
      notes.push(`The ${ciLabel(e.ciLevel)} is widened to match the correction: it excludes 0 exactly when the test is clear.`);
    }
    if (primary.lostToCorrection) {
      notes.push(`Before the correction ${pClause(e.pRaw, { digits: pDigitsFor(e.alpha) })}; after it the difference is not clear.`);
    }
  }
  if (primary.chip === 'too-few') {
    notes.push(`The tests are in the details below; a verdict needs ${MIN_VERDICT_UNITS} ${e.unit === 'patient' ? 'patients' : 'cases'}.`);
  }
  const eq = e.equivalence;
  if (eq?.beyondRange) {
    const [lo, hi] = e.metric.range!;
    notes.push(`A margin of ±${eq.margin} is as wide as the whole range (${lo} to ${hi}), so equivalence was not tested.`);
  } else if (eq && eq.margin > 0) {
    notes.push(`Equivalence by two one-sided tests (TOST, ${ciLabel(eq.ciLevel)}) with margin ±${eq.margin}${unitSuffix(e.metric)}.`);
    if (e.family > 1) notes.push('Equivalence is not corrected across pairs.');
    if (finite(e.maxAbsDiff) && eq.margin > e.maxAbsDiff) {
      notes.push('The margin is wider than every single case’s difference; check it was chosen before looking at the data.');
    }
  }
  const contextUsed = context.filter((v) => v.chip !== 'too-few');
  if (contextUsed.length > 0) notes.push('Other measures are context, not corrected for testing several measures.');
  for (const v of context) notes.push(...droppedNotes(v.evidence));
  return notes;
}

/**
 * The verdict for one pair of models over one or more measures. The first
 * measure is the primary one; it sets the chip.
 */
export function verdict(evidence: readonly MetricEvidence[]): Verdict {
  if (evidence.length === 0) throw new Error('verdict: give at least one measure.');
  const perMetric = evidence.map((e, i): MetricVerdict => ({ ...judge(e), role: i === 0 ? 'primary' : 'context' }));
  const primary = perMetric[0]!;
  const others = perMetric.slice(1);
  const primaryOutcome = outcome(primary);
  const mixed =
    primaryOutcome !== null && others.some((v) => outcome(v) !== null && outcome(v) !== primaryOutcome);
  return {
    chip: primary.chip,
    sentence: mixed ? mixedSentence(perMetric) : primary.sentence,
    detail: decidedLine(primary.evidence),
    notes: notesFor(primary, others),
    perMetric,
    mixed,
  };
}

// --- from the app's comparison objects ------------------------------------------

/**
 * Level of the printed interval: 1 − α·p/p_adj. It excludes 0 exactly when the
 * adjusted p is below α, and lies between 1 − α and 1 − α/m (Bonferroni) for
 * Holm and BH. One comparison, or no correction: 1 − α.
 */
export function matchedLevel(alpha: number, pRaw: number, pAdj: number, family: number, correction: Adjustment): number {
  if (family <= 1 || correction === 'none') return 1 - alpha;
  if (!(pAdj > 0) || !Number.isFinite(pRaw)) return 1 - alpha / family;
  return 1 - alpha * Math.min(1, Math.max(1 / family, pRaw / pAdj));
}

/**
 * Evidence from one {@link PairComparison} of the paired leaderboard. `orient`
 * fixes which model is "a" (the comparison orders the better mean first, which
 * can differ between measures); the difference and interval flip with it.
 */
export function evidenceFromPair(
  c: PairComparison,
  ctx: {
    metric: MetricInfo;
    alpha: number;
    adjust: Adjustment;
    /** Comparisons in the adjusted family. */
    family: number;
    /** Equivalence margin; 0 or undefined is off. */
    margin?: number;
    orient?: { a: string; b: string };
    /** Name to print for a model id; defaults to the id. */
    nameOf?: (id: string) => string;
  },
): MetricEvidence {
  const flip = ctx.orient !== undefined && c.a === ctx.orient.b && c.b === ctx.orient.a;
  const name = ctx.nameOf ?? ((id: string) => id);
  const aId = flip ? c.b : c.a;
  const bId = flip ? c.a : c.b;
  const s = flip ? -1 : 1;
  const al = c.alignment;
  const dropped = {
    onlyA: (flip ? al.onlyB : al.onlyA).length,
    onlyB: (flip ? al.onlyA : al.onlyB).length,
    failed: al.nonFinite.length,
    failedA: (flip ? al.nonFiniteB : al.nonFiniteA).length,
    failedB: (flip ? al.nonFiniteA : al.nonFiniteB).length,
  };
  const t = c.inference;
  const common = {
    metric: ctx.metric,
    a: name(aId),
    b: name(bId),
    aId,
    bId,
    n: al.n,
    unit: c.unit,
    units: c.units,
    alpha: ctx.alpha,
    correction: ctx.adjust,
    family: ctx.family,
    maxAbsDiff: c.maxAbsDiff,
    dropped,
  };
  const margin = ctx.margin !== undefined && ctx.margin > 0 ? ctx.margin : 0;
  const range = ctx.metric.range;
  const beyondRange = margin > 0 && range !== undefined && margin >= range[1] - range[0];
  if (!t) {
    return {
      ...common,
      meanA: NaN,
      meanB: NaN,
      meanDiff: NaN,
      ciLow: NaN,
      ciHigh: NaN,
      ciLevel: 1 - ctx.alpha,
      significant: false,
      p: NaN,
      pRaw: NaN,
      ...(c.error ? { reason: c.error } : {}),
    };
  }
  const level = matchedLevel(ctx.alpha, t.pTwoSided, c.pAdjusted, ctx.family, ctx.adjust);
  const half = t.se === 0 ? 0 : studentTQuantile(1 - (1 - level) / 2, t.df) * t.se;
  const lo = t.meanDiff - half;
  const hi = t.meanDiff + half;
  const out: MetricEvidence = {
    ...common,
    meanA: flip ? t.meanB : t.meanA,
    meanB: flip ? t.meanA : t.meanB,
    meanDiff: s * t.meanDiff,
    ciLow: flip ? -hi : lo,
    ciHigh: flip ? -lo : hi,
    ciLevel: level,
    significant: c.significant,
    p: c.pAdjusted,
    pRaw: t.pTwoSided,
  };
  if (margin > 0 && (c.tost || beyondRange)) {
    out.equivalence = {
      margin,
      ciLow: c.tost ? (flip ? -c.tost.ciHigh : c.tost.ciLow) : NaN,
      ciHigh: c.tost ? (flip ? -c.tost.ciLow : c.tost.ciHigh) : NaN,
      ciLevel: 1 - 2 * ctx.alpha,
      equivalent: !beyondRange && (c.tost?.equivalent ?? false),
      ...(beyondRange ? { beyondRange } : {}),
    };
  }
  return out;
}

/** The comparison of models `x` and `y` in a leaderboard, in either order. */
export function findPair(lb: Leaderboard, x: string, y: string): PairComparison | undefined {
  return lb.comparisons.find((c) => (c.a === x && c.b === y) || (c.a === y && c.b === x));
}

/** Comparisons in the leaderboard's adjusted family that a test ran on. */
export function familySize(lb: Leaderboard): number {
  return lb.comparisons.filter((c) => c.inference !== null).length;
}

/**
 * The pair the answer is about. Two models: that pair. All pairs: the first
 * and second ranked. Each vs baseline: the best-ranked other model against the
 * baseline. Undefined when the leaderboard has no such comparison.
 */
export function headlinePair(
  lb: Leaderboard,
  mode: 'all-pairs' | 'vs-baseline',
  baseline?: string,
): { a: string; b: string } | undefined {
  const order = lb.rows.map((r) => r.id);
  if (mode === 'vs-baseline') {
    const top = order.find((id) => id !== baseline);
    if (!top || !baseline || !findPair(lb, top, baseline)) return undefined;
    return { a: top, b: baseline };
  }
  if (order.length < 2 || !findPair(lb, order[0]!, order[1]!)) return undefined;
  return { a: order[0]!, b: order[1]! };
}

export type RankChip = 'best' | 'best-tied' | 'similar' | 'worse' | 'too-few' | 'not-comparable';

export const RANK_CHIP_LABEL: Record<RankChip, string> = {
  best: 'Best',
  'best-tied': 'Best (tied)',
  similar: 'Similar',
  worse: 'Worse',
  'too-few': 'Too few cases',
  'not-comparable': 'Not comparable',
};

/**
 * A chip per leaderboard row against the top-ranked model, read from the
 * all-pairs comparisons the leaderboard already holds, with the same rules as
 * the verdict. Null when they are not there (each-vs-baseline mode) or for
 * fewer than 3 models. Rows tied at rank 1 read "Best (tied)". A row whose
 * comparison contradicts the ranking (it is clearly better on the cases the two
 * share) gets no chip.
 */
export function rankChips(
  lb: Leaderboard,
  mode: 'all-pairs' | 'vs-baseline',
  ctx: { metric: MetricInfo; margin?: number },
): Map<string, RankChip | null> | null {
  if (mode !== 'all-pairs' || lb.rows.length < 3) return null;
  const best = lb.rows[0]!.id;
  const tiedAtTop = lb.rows.filter((r) => r.rank === 1).length > 1;
  const family = familySize(lb);
  const out = new Map<string, RankChip | null>([[best, tiedAtTop ? 'best-tied' : 'best']]);
  for (const row of lb.rows.slice(1)) {
    const c = findPair(lb, best, row.id);
    if (!c) {
      out.set(row.id, null);
      continue;
    }
    const v = metricVerdict(
      evidenceFromPair(c, {
        metric: ctx.metric,
        alpha: lb.alpha,
        adjust: lb.adjust,
        family,
        margin: ctx.margin,
        orient: { a: best, b: row.id },
      }),
    );
    const chip: RankChip | null =
      v.chip === 'too-few' || v.chip === 'not-comparable'
        ? v.chip
        : v.chip === 'clear'
          ? betterOf(c, lb.higherIsBetter) === best
            ? 'worse'
            : null
          : row.rank === 1
            ? 'best-tied'
            : 'similar';
    out.set(row.id, chip);
  }
  return out;
}

/**
 * Short names for sentences: "nnUNet-3d" for "nnUNet-3d@imported" when no two
 * models share a name; the full id otherwise.
 */
export function displayNames(ids: readonly string[]): (id: string) => string {
  const short = (id: string) => {
    const at = id.lastIndexOf('@');
    return at > 0 ? id.slice(0, at) : id;
  };
  const unique = new Set(ids.map(short)).size === ids.length;
  return unique ? short : (id) => id;
}
