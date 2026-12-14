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
 *  2. Not comparable: a distance measure (HD95, ASSD) has no value for exactly one
 *     model on some cases, and those cases are more than 10% of the pair's cases,
 *     or at least 2 (and at least 2%) and mostly one model's. Leaving them out
 *     would judge that model on the cases it has values for only. The sentence
 *     says "empty prediction" only when that is known (`dropped.emptyA/B`: the
 *     case was scored in the app with nothing predicted, or its Dice is 0);
 *     otherwise the value is called missing. Cases with no value for either
 *     model (an empty reference) are left out of the share and only noted.
 *  3. Equivalent within margin: a margin is set, it is narrower than the measure's
 *     whole range, and the TOST (1 − 2α) interval lies strictly inside ±margin. A
 *     non-significant p never counts as equivalence. When the models also differ
 *     clearly, the sentence names the better one "but by less than the margin".
 *  4. Clear difference: the adjusted p (Holm or BH, as chosen) is below α. With one
 *     comparison the interval is the 95% t interval, which agrees with the test.
 *     With m > 1 corrected comparisons it is the Bonferroni simultaneous interval
 *     (1 − α/m), which covers all m differences together; in the rare case Holm or
 *     BH is clear but that interval just reaches 0, the notes say so.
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

import { MIN_RANK_UNITS, betterOf, studentTQuantile, type Adjustment, type Leaderboard, type PairComparison } from '../stats/paired-t';
import { count, pClause, pDigitsFor } from '../ui/format';
import { pushTo } from '../collections/group';

export type VerdictChip = 'clear' | 'none' | 'equivalent' | 'too-few' | 'not-comparable';

/** The chip's visible text (spec §9.1 rule 3, plus a caveat chip). Never colour alone. */
export const CHIP_LABEL: Record<VerdictChip, string> = {
  clear: 'Clear difference',
  none: 'No clear difference',
  equivalent: 'Equivalent within margin',
  'too-few': 'Too few cases',
  'not-comparable': 'Not comparable',
};

/** Fewest independent units (patients, or cases) a verdict is given for (rule 1); the ranking uses the same. */
export const MIN_VERDICT_UNITS = MIN_RANK_UNITS;

/** Longest verdict sentence and "How we decided" line (one line of text). */
export const MAX_SENTENCE = 120;

/** Share of a pair's cases a distance measure may lose to failures before it is not comparable. */
const MAX_FAILED_SHARE = 0.1;
/** Fewest failures, as a share of the pair's cases, for the one-sided rule. */
const MIN_ONE_SIDED_SHARE = 0.02;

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
  /** t interval: 1 − α, or the simultaneous 1 − α/m with m corrected comparisons (rule 4). */
  ciLow: number;
  ciHigh: number;
  ciLevel: number;
  /** The interval is a Bonferroni simultaneous interval over the family. */
  simultaneous: boolean;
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
  /**
   * Cases left out of the pair: scored by one model only; with no value for exactly one
   * model (failed = failedA + failedB); or with no value for either model (both).
   * emptyA / emptyB: of failedA / failedB, the cases known to be an empty prediction
   * (absent: none known); the rest are values missing for another or unknown reason.
   */
  dropped: {
    onlyA: number;
    onlyB: number;
    failed: number;
    failedA: number;
    failedB: number;
    both: number;
    emptyA?: number;
    emptyB?: number;
  };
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
  /**
   * "How we decided" for a verdict; "Why no verdict" for Too few cases and Not
   * comparable, whose test result is in the notes only.
   */
  detailLabel: 'How we decided' | 'Why no verdict';
  /** The line after `detailLabel` (≤ 120 characters). */
  detail: string;
  /** Cases left out, shown next to the sentence (not behind Details). */
  caveats: string[];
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

const percent = (level: number) => `${Number((level * 100).toFixed(2))}%`;

/**
 * "95% CI" for 0.95. A simultaneous interval over `family` comparisons (level
 * 1 − α/m) is named by what it covers together: "95% CI adjusted for 3
 * comparisons"; its own level ("98.33%") is in the notes. Without `family`,
 * "98.33% CI (simultaneous)".
 */
export function ciLabel(level: number, simultaneous = false, family?: number): string {
  if (!simultaneous) return `${percent(level)} CI`;
  if (!family || family < 2) return `${percent(level)} CI (simultaneous)`;
  return `${percent(1 - (1 - level) * family)} CI adjusted for ${family} comparisons`;
}

/** "95% CI −0.03 to +0.01", or "95% CI adjusted for 3 comparisons: −0.03 to +0.01". */
export function ciRange(level: number, simultaneous: boolean, family: number | undefined, low: string, high: string): string {
  const label = ciLabel(level, simultaneous, family);
  return `${label}${/comparisons$/.test(label) ? ':' : ''} ${low} to ${high}`;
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
  // A bound that is not 0 keeps its sign: "−0.3 to +0.04", not "−0.3 to 0.0" (up to 4 decimals).
  for (const bound of [low, high]) {
    while (d < 4 && Number.isFinite(bound) && bound !== 0 && roundTo(bound, d) === 0) d++;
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
function failureCaveat(e: MetricEvidence): { who: string | null; failed: number; total: number; empty: number } | null {
  const { failedA, failedB } = e.dropped;
  // Only cases where exactly one model has no value; none for either is an empty reference.
  const failed = failedA + failedB;
  if (!e.metric.distance || failed === 0) return null;
  const total = e.n + failed;
  const oneSided =
    failed >= 2 && failed / total >= MIN_ONE_SIDED_SHARE && (failedA >= 3 * failedB || failedB >= 3 * failedA);
  if (failed / total <= MAX_FAILED_SHARE && !oneSided) return null;
  const who = failedA >= 3 * failedB ? e.a : failedB >= 3 * failedA ? e.b : null;
  return { who, failed, total, empty: knownEmpty(e) };
}

/** Of the one-sided failures, how many are known empty predictions. */
function knownEmpty(e: MetricEvidence): number {
  return Math.min(e.dropped.emptyA ?? 0, e.dropped.failedA) + Math.min(e.dropped.emptyB ?? 0, e.dropped.failedB);
}

/** "HD95", or "values" for a measure without a technical name. */
function valueName(m: MetricInfo): string {
  return m.technical || 'values';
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
    const v = valueName(m);
    // "Empty prediction" only when known; otherwise the value is missing (an imported file's blank or NaN).
    const named =
      caveat.empty === caveat.failed
        ? (w: string) => `Not comparable on ${m.plain}: ${w} has no boundary on ${of} (empty prediction).`
        : caveat.empty === 0
          ? (w: string) => `Not comparable on ${m.plain}: ${v} missing for ${w} on ${of}.`
          : (w: string) => `Not comparable on ${m.plain}: ${w} has no ${v} on ${of} (missing or empty prediction).`;
    const unnamed =
      caveat.empty === caveat.failed
        ? `Not comparable on ${m.plain}: no boundary on ${of} (empty prediction).`
        : `Not comparable on ${m.plain}: ${v} missing on ${of}.`;
    return {
      metric: m,
      chip: 'not-comparable',
      sentence: firstThatFits([
        ...(caveat.who ? withNames(caveat.who, '', (w) => [named(w)]) : []),
        unnamed,
        `Not comparable on ${m.plain}: values missing on ${of}.`,
      ]),
      evidence: e,
    };
  }

  const excludesZero = e.ciLow > 0 || e.ciHigh < 0;
  // One comparison: the interval and the test agree. Simultaneous: the chip follows Holm/BH.
  const clear = e.significant && (e.simultaneous || excludesZero);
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
        const d = decimalsFor(m.decimals, e.ciLow, e.ciHigh, excludesZero);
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
    const d = decimalsFor(m.decimals, lo, hi, excludesZero);
    const nums = `${numberLead(m)}${signed(diff, d)}${unitSuffix(m)} (${ciRange(e.ciLevel, e.simultaneous, e.family, signed(lo, d), signed(hi, d))})`;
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
  const nums = `${numberLead(m)}${signed(e.meanDiff, d)}${unitSuffix(m)}, ${ciRange(e.ciLevel, e.simultaneous, e.family, signed(e.ciLow, d), signed(e.ciHigh, d))}, ${casesText(e)}`;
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
    pushTo(groups, o, v.metric.plain);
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
  if (!testRan(e)) {
    return firstThatFits([e.reason ? `No paired test ran: ${e.reason}` : 'No paired test ran.', 'No paired test ran.']);
  }
  return testLine(e);
}

function testRan(e: MetricEvidence): boolean {
  return e.units >= 2 && finite(e.meanDiff, e.ciLow, e.ciHigh);
}

/**
 * "Why no verdict", in one line, for Too few cases and Not comparable. The test
 * still ran and its p-value is in the notes, but it is not shown next to the
 * chip, where it would read as a decision.
 */
function whyNoVerdictLine(v: MetricVerdict): string {
  const e = v.evidence;
  const under = testRan(e) ? ' The test result is under Details.' : '';
  if (v.chip === 'too-few') {
    if (!testRan(e)) return decidedLine(e);
    const unitWord = e.unit === 'patient' ? 'patients' : 'cases';
    return firstThatFits([
      `${unitsText(e)}; a verdict needs at least ${MIN_VERDICT_UNITS} ${unitWord}.${under}`,
      `${unitsShort(e)}; a verdict needs at least ${MIN_VERDICT_UNITS}.${under}`,
      `${unitsShort(e)}; a verdict needs at least ${MIN_VERDICT_UNITS}.`,
    ]);
  }
  const c = failureCaveat(e)!;
  const v2 = valueName(e.metric);
  return firstThatFits([
    `${c.failed} of ${c.total} cases have no ${v2} for one model; leaving them out could bias the comparison.${under}`,
    `${c.failed} of ${c.total} cases have no ${v2} for one model.${under}`,
    `${c.failed} of ${c.total} cases have no ${v2} for one model.`,
  ]);
}

/** The paired test, its correction, p and α, in one line. */
function testLine(e: MetricEvidence): string {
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
  const { onlyA, onlyB, failedA, failedB, both } = e.dropped;
  const emptyA = e.metric.distance ? Math.min(e.dropped.emptyA ?? 0, failedA) : 0;
  const emptyB = e.metric.distance ? Math.min(e.dropped.emptyB ?? 0, failedB) : 0;
  const whose = (na: number, nb: number) =>
    [na > 0 ? `${e.a} on ${count(na, 'case')}` : '', nb > 0 ? `${e.b} on ${count(nb, 'case')}` : ''].filter(Boolean).join(', ');
  // Known empty predictions: a distance measure has no boundary to measure.
  if (emptyA + emptyB > 0) {
    out.push(
      `${count(emptyA + emptyB, 'case')} left out of ${e.metric.plain}: no boundary for ${whose(emptyA, emptyB)} (empty prediction).`,
    );
  }
  // Anything else is a missing value: an imported blank or "NaN", not a known failure.
  const missingA = failedA - emptyA;
  const missingB = failedB - emptyB;
  if (missingA + missingB > 0) {
    const what = e.metric.technical ? `${e.metric.technical} missing` : 'no value';
    out.push(`${count(missingA + missingB, 'case')} left out of ${e.metric.plain}: ${what} for ${whose(missingA, missingB)}.`);
  }
  if (both > 0) {
    out.push(
      e.metric.distance
        ? `${count(both, 'case')} left out of ${e.metric.plain}: no boundary for either model (for example an empty reference).`
        : `${count(both, 'case')} left out of ${e.metric.plain}: no value for either model.`,
    );
  }
  if (onlyA + onlyB > 0) out.push(`${count(onlyA + onlyB, 'case')} scored by only one of the two models left out.`);
  return out;
}

/** Notes for the primary measure (dropped cases are caveats, shown apart). */
function notesFor(primary: MetricVerdict, context: readonly MetricVerdict[]): string[] {
  const e = primary.evidence;
  const notes: string[] = [];
  const ran = e.units >= 2 && finite(e.meanDiff, e.ciLow, e.ciHigh);
  const noVerdict = primary.chip === 'too-few' || primary.chip === 'not-comparable';
  if (ran && noVerdict) {
    // The test still ran; it stays here, away from the chip, so it does not read as a decision.
    notes.push(`Not used for a verdict: ${testLine(e)}`);
  }
  if (ran) {
    if (e.unit === 'patient') {
      notes.push('Cases of one patient are correlated, so each patient counts once; means weight patients equally.');
    }
    if (e.simultaneous) {
      notes.push(
        `Intervals are simultaneous ${ciLabel(e.ciLevel)}s (Bonferroni, 1 − α/${e.family}): together they cover all ${e.family} differences.`,
      );
      if (e.correction === 'bh') {
        notes.push('Benjamini–Hochberg controls the false discovery rate; the chip uses it, the interval does not.');
      }
      const reachesZero = !(e.ciLow > 0 || e.ciHigh < 0);
      if (primary.betterId !== undefined && e.significant && reachesZero) {
        const name = e.correction === 'holm' ? 'Holm' : 'Benjamini–Hochberg';
        notes.push(`Clear after ${name} correction; the simultaneous interval just reaches 0.`);
      }
    }
    if (primary.lostToCorrection) {
      notes.push(`Before the correction ${pClause(e.pRaw, { digits: pDigitsFor(e.alpha) })}; after it the difference is not clear.`);
    }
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
  if (primary.chip === 'clear' && !(eq && eq.margin > 0)) {
    notes.push('Clear means unlikely to be chance, not necessarily large enough to matter. Options › Equivalence margin tests that.');
  }
  const contextUsed = context.filter((v) => v.chip !== 'too-few');
  if (contextUsed.length > 0) notes.push('Other measures are context, not corrected for testing several measures.');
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
  const noVerdict = primary.chip === 'too-few' || primary.chip === 'not-comparable';
  return {
    chip: primary.chip,
    sentence: mixed ? mixedSentence(perMetric) : primary.sentence,
    detailLabel: noVerdict ? 'Why no verdict' : 'How we decided',
    detail: noVerdict ? whyNoVerdictLine(primary) : decidedLine(primary.evidence),
    caveats: perMetric.flatMap((v) => droppedNotes(v.evidence)),
    notes: notesFor(primary, others),
    perMetric,
    mixed,
  };
}

// --- from the app's comparison objects ------------------------------------------

/**
 * The interval printed for a comparison: the (1 − α) t interval, or with m > 1
 * corrected comparisons the Bonferroni simultaneous (1 − α/m) t interval, which
 * covers all m differences together. Null when no test ran.
 */
export function pairInterval(
  c: PairComparison,
  alpha: number,
  family: number,
  adjust: Adjustment,
): { low: number; high: number; level: number; simultaneous: boolean } | null {
  const t = c.inference;
  if (!t) return null;
  const simultaneous = family > 1 && adjust !== 'none';
  const level = simultaneous ? 1 - alpha / family : 1 - alpha;
  const half = t.se === 0 ? 0 : studentTQuantile(1 - (1 - level) / 2, t.df) * t.se;
  return { low: t.meanDiff - half, high: t.meanDiff + half, level, simultaneous };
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
    /**
     * Is this model's missing value on this case known to be an empty prediction?
     * Without it every one-sided missing value is called missing, never "empty prediction".
     */
    emptyPrediction?: (modelId: string, caseId: string) => boolean;
  },
): MetricEvidence {
  const flip = ctx.orient !== undefined && c.a === ctx.orient.b && c.b === ctx.orient.a;
  const name = ctx.nameOf ?? ((id: string) => id);
  const aId = flip ? c.b : c.a;
  const bId = flip ? c.a : c.b;
  const s = flip ? -1 : 1;
  const al = c.alignment;
  const inB = new Set(al.nonFiniteB);
  const both = al.nonFiniteA.filter((id) => inB.has(id)).length;
  const onlyANonFinite = al.nonFiniteA.length - both;
  const onlyBNonFinite = al.nonFiniteB.length - both;
  const failedA = flip ? onlyBNonFinite : onlyANonFinite;
  const failedB = flip ? onlyANonFinite : onlyBNonFinite;
  const isEmpty = ctx.emptyPrediction;
  const inA = new Set(al.nonFiniteA);
  const emptyOf = (model: string, ids: readonly string[]) => (isEmpty ? ids.filter((id) => isEmpty(model, id)).length : 0);
  const emptyCA = emptyOf(c.a, al.nonFiniteA.filter((id) => !inB.has(id)));
  const emptyCB = emptyOf(c.b, al.nonFiniteB.filter((id) => !inA.has(id)));
  const dropped = {
    onlyA: (flip ? al.onlyB : al.onlyA).length,
    onlyB: (flip ? al.onlyA : al.onlyB).length,
    failed: failedA + failedB,
    failedA,
    failedB,
    both,
    ...(isEmpty ? { emptyA: flip ? emptyCB : emptyCA, emptyB: flip ? emptyCA : emptyCB } : {}),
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
      simultaneous: false,
      significant: false,
      p: NaN,
      pRaw: NaN,
      ...(c.error ? { reason: c.error } : {}),
    };
  }
  const ci = pairInterval(c, ctx.alpha, ctx.family, ctx.adjust)!;
  const lo = ci.low;
  const hi = ci.high;
  const out: MetricEvidence = {
    ...common,
    meanA: flip ? t.meanB : t.meanA,
    meanB: flip ? t.meanA : t.meanB,
    meanDiff: s * t.meanDiff,
    ciLow: flip ? -hi : lo,
    ciHigh: flip ? -lo : hi,
    ciLevel: ci.level,
    simultaneous: ci.simultaneous,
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
 * ranked against the next row the ranking can judge against it (not "Too few
 * cases" or "Not comparable" by `rankChips`' rules, when `ctx` is given), so
 * the verdict and the ranking talk about the same pair; the second ranked when
 * none can be judged. Each vs baseline: the best-ranked other model against the
 * baseline. Undefined when the leaderboard has no such comparison.
 */
export function headlinePair(
  lb: Leaderboard,
  mode: 'all-pairs' | 'vs-baseline',
  baseline?: string,
  ctx?: { metric: MetricInfo; margin?: number },
): { a: string; b: string } | undefined {
  const order = lb.rows.map((r) => r.id);
  if (mode === 'vs-baseline') {
    const top = order.find((id) => id !== baseline);
    if (!top || !baseline || !findPair(lb, top, baseline)) return undefined;
    return { a: top, b: baseline };
  }
  if (order.length < 2 || !findPair(lb, order[0]!, order[1]!)) return undefined;
  const top = order[0]!;
  if (ctx) {
    const family = familySize(lb);
    const judged = lb.rows.slice(1).find((row) => {
      const chip = chipAgainstTop(lb, top, row, ctx, family);
      return !UNSETTLED_RANK_CHIPS.includes(chip);
    });
    if (judged) return { a: top, b: judged.id };
  }
  return { a: top, b: order[1]! };
}

export type RankChip = 'best' | 'best-tied' | 'top' | 'similar' | 'worse' | 'better' | 'too-few' | 'not-comparable';

export const RANK_CHIP_LABEL: Record<RankChip, string> = {
  best: 'Best',
  'best-tied': 'Best (tied)',
  top: 'Top ranked',
  similar: 'Similar',
  worse: 'Worse',
  better: 'Better than #1',
  'too-few': 'Too few cases',
  'not-comparable': 'Not comparable',
};

/** A row's chip does not settle it against the top model. */
export const UNSETTLED_RANK_CHIPS: readonly RankChip[] = ['too-few', 'not-comparable'];

/** A non-top row's chip against the top row `best`, by the verdict's rules. */
function chipAgainstTop(
  lb: Leaderboard,
  best: string,
  row: Leaderboard['rows'][number],
  ctx: { metric: MetricInfo; margin?: number },
  family: number,
): RankChip {
  const c = findPair(lb, best, row.id);
  if (!c) return 'too-few';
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
  if (v.chip === 'too-few' || v.chip === 'not-comparable') return v.chip;
  if (v.chip === 'clear') return betterOf(c, lb.higherIsBetter) === best ? 'worse' : 'better';
  return row.rank === 1 ? 'best-tied' : 'similar';
}

/**
 * A chip per leaderboard row against the top-ranked model, read from the
 * all-pairs comparisons the leaderboard already holds, with the same rules as
 * the verdict (fewest units, not comparable, the multiplicity correction).
 * Null when they are not there (each-vs-baseline mode) or for fewer than 3
 * models.
 *
 * - Another row: Too few cases or Not comparable as the verdict would say;
 *   Worse when the verdict rules find the top model clearly better; Better
 *   than #1 when they find this row clearly better (possible when models are
 *   scored on different cases); otherwise Similar (Best (tied) when it also
 *   shares rank 1 and the top row is Best (tied)).
 * - The top row: Best only when every other row is settled (none is Too few
 *   cases or Not comparable), none is Better than #1, and at least one is
 *   Worse; Best (tied) when another row also shares rank 1. Otherwise Too few
 *   cases when every other row is Too few cases or Not comparable (Not
 *   comparable when all are), else Top ranked.
 */
export function rankChips(
  lb: Leaderboard,
  mode: 'all-pairs' | 'vs-baseline',
  ctx: { metric: MetricInfo; margin?: number },
): Map<string, RankChip> | null {
  if (mode !== 'all-pairs' || lb.rows.length < 3) return null;
  const best = lb.rows[0]!.id;
  const family = familySize(lb);
  const others = new Map<string, RankChip>();
  for (const row of lb.rows.slice(1)) others.set(row.id, chipAgainstTop(lb, best, row, ctx, family));
  const chips = [...others.values()];
  const settled = chips.every((c) => !UNSETTLED_RANK_CHIPS.includes(c));
  const out = new Map<string, RankChip>();
  if (settled && !chips.includes('better') && chips.includes('worse')) {
    out.set(best, chips.includes('best-tied') ? 'best-tied' : 'best');
    for (const [id, chip] of others) out.set(id, chip);
    return out;
  }
  // No "Best" without evidence that the top model is better than the rest.
  const unjudged = chips.every((c) => UNSETTLED_RANK_CHIPS.includes(c));
  out.set(best, !unjudged ? 'top' : chips.every((c) => c === 'not-comparable') ? 'not-comparable' : 'too-few');
  for (const [id, chip] of others) out.set(id, chip === 'best-tied' ? 'similar' : chip);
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
