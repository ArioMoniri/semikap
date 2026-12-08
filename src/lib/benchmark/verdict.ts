/**
 * The verdict sentence (UX spec §5 Level 0, §9.1 rule 3): one chip and one
 * plain sentence from the paired comparison the app has already computed.
 *
 * Chips: Clear difference · No clear difference · Equivalent within margin ·
 * Too few cases. The rules, in order, for one measure:
 *
 *  1. Too few cases: fewer than {@link MIN_VERDICT_CASES} paired cases, or no
 *     test or interval could be computed (models share fewer than 2 cases).
 *     The paired t-test itself runs from 2 cases and stays in the detailed
 *     results; below 10 its interval leans entirely on the differences being
 *     normal, which so few cases cannot show, and the exact Wilcoxon
 *     signed-rank test cannot reach p < 0.05 two-sided until 6 cases. One case
 *     can swing the answer, so no sentence claims a result.
 *  2. Equivalent within margin: only when a margin is set and the TOST
 *     (1 − 2α) interval lies strictly inside ±margin (two one-sided tests). A
 *     non-significant p never counts as equivalence. With patient clusters the
 *     patient-level (1 − α) interval must also lie inside, because TOST treats
 *     cases as independent.
 *  3. Clear difference: the interval excludes 0 (strictly; a bound at exactly 0
 *     does not) and the app's own call agrees: the adjusted p (Holm or BH, as
 *     chosen) is below α. The interval is the patient-level bootstrap when some
 *     patient has several cases, otherwise the paired t interval.
 *  4. No clear difference otherwise. Never "the same".
 *
 * Several measures: the first is the primary one (the metric selected in the
 * comparison) and sets the chip. The others are context: when they disagree
 * the sentence says so ("A is better on overlap; no clear difference on
 * boundary error"), and the detail notes that they are not corrected for
 * testing several measures. Margins are in the primary measure's unit, so they
 * are never applied to the others.
 *
 * Pure: no React, no store. Tests: tests/verdict.test.ts.
 */

import type { Adjustment, Leaderboard, PairComparison } from '../stats/paired-t';
import { count, pClause, pDigitsFor } from '../ui/format';

export type VerdictChip = 'clear' | 'none' | 'equivalent' | 'too-few';

/** The chip's visible text (spec §9.1 rule 3). The chip is never colour alone. */
export const CHIP_LABEL: Record<VerdictChip, string> = {
  clear: 'Clear difference',
  none: 'No clear difference',
  equivalent: 'Equivalent within margin',
  'too-few': 'Too few cases',
};

/** Fewest paired cases a verdict sentence is given for (see rule 1 above). */
export const MIN_VERDICT_CASES = 10;

/** Longest verdict sentence (the copy rule for one line of text). */
export const MAX_SENTENCE = 120;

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
}

const BUILTIN: Record<string, Omit<MetricInfo, 'key' | 'higherIsBetter'>> = {
  dice: { technical: 'Dice', plain: 'overlap', betterPhrase: 'overlaps the reference better', decimals: 2 },
  iou: { technical: 'IoU', plain: 'strict overlap', betterPhrase: 'overlaps the reference better', decimals: 2 },
  hd95: { technical: 'HD95', plain: 'boundary error', betterPhrase: 'has a smaller boundary error', unit: 'mm', decimals: 1 },
  assd: {
    technical: 'ASSD',
    plain: 'average boundary error',
    betterPhrase: 'has a smaller average boundary error',
    unit: 'mm',
    decimals: 1,
  },
  brier: { technical: 'Brier', plain: 'probability error', betterPhrase: 'gives more accurate probabilities', decimals: 3 },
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

/** One measure's comparison of two models, difference = a − b. */
export interface MetricEvidence {
  metric: MetricInfo;
  a: string;
  b: string;
  /** Paired cases. */
  n: number;
  meanA: number;
  meanB: number;
  meanDiff: number;
  /** The interval the verdict reads: patient-level bootstrap when present, else paired t. */
  ciLow: number;
  ciHigh: number;
  /** 0.95 for α = 0.05. */
  ciLevel: number;
  ciSource: 't' | 'patient-bootstrap';
  /** Patients behind a patient-level interval. */
  clusters?: number;
  /** The app's significance call: adjusted two-sided p < α. */
  significant: boolean;
  /** Adjusted two-sided p (equals the raw p for a family of 1). */
  p: number;
  alpha: number;
  correction: Adjustment;
  /** Comparisons in the adjusted family. */
  family: number;
  /** Set only when an equivalence margin is configured and TOST ran. */
  equivalence?: { margin: number; ciLow: number; ciHigh: number; ciLevel: number; equivalent: boolean };
  /** Why no test ran, when it did not. */
  reason?: string;
}

export interface MetricVerdict {
  metric: MetricInfo;
  chip: VerdictChip;
  sentence: string;
  /** The better model, for a clear difference. */
  better?: string;
  /** Clear by the interval but not after the multiplicity correction. */
  lostToCorrection?: boolean;
  evidence: MetricEvidence;
}

export interface Verdict {
  chip: VerdictChip;
  sentence: string;
  /** "How we decided": the test, correction, p and any caveat, in plain words. */
  detail: string;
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
 * significant figures of the interval's half-width when that needs more (at most 4), and enough that an interval excluding 0 never prints a
 * bound of 0. At most 6.
 */
export function decimalsFor(base: number, low: number, high: number, excludesZero: boolean): number {
  let d = base;
  const half = (high - low) / 2;
  // Two significant figures of the half-width: 0.0084 → 3 decimals, 0.1 → 2, 0.59 → 1.
  if (Number.isFinite(half) && half > 0) d = Math.max(d, Math.min(4, Math.floor(-Math.log10(half)) + 1));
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

// --- one measure ------------------------------------------------------------

function finite(...v: number[]): boolean {
  return v.every((x) => Number.isFinite(x));
}

/** The chip and sentence for one measure. */
export function metricVerdict(e: MetricEvidence): MetricVerdict {
  const m = e.metric;
  const cases = count(e.n, 'case');
  if (e.n < 2 || !finite(e.meanDiff, e.ciLow, e.ciHigh)) {
    const why = e.n < 2 ? `the models share ${cases}` : 'no interval could be computed';
    return {
      metric: m,
      chip: 'too-few',
      sentence: firstThatFits([`Too few cases to judge ${m.plain}: ${why}.`, `Too few cases to judge ${m.plain}.`]),
      evidence: e,
    };
  }
  if (e.n < MIN_VERDICT_CASES) {
    return {
      metric: m,
      chip: 'too-few',
      sentence: firstThatFits([
        `Too few cases to judge ${m.plain}: ${count(e.n, 'paired case')}; a verdict needs at least ${MIN_VERDICT_CASES}.`,
        `Too few cases to judge ${m.plain}: ${count(e.n, 'paired case')}.`,
      ]),
      evidence: e,
    };
  }

  const eq = e.equivalence;
  if (eq && eq.margin > 0 && finite(eq.ciLow, eq.ciHigh)) {
    const inside = (lo: number, hi: number) => lo > -eq.margin && hi < eq.margin;
    const equivalent =
      eq.equivalent && inside(eq.ciLow, eq.ciHigh) && (e.ciSource === 't' || inside(e.ciLow, e.ciHigh));
    if (equivalent) {
      const d = decimalsFor(m.decimals, eq.ciLow, eq.ciHigh, false);
      const nums = `${numberLead(m)}${signed(e.meanDiff, d)}${unitSuffix(m)} (${ciLabel(eq.ciLevel)} ${signed(eq.ciLow, d)} to ${signed(eq.ciHigh, d)})`;
      const margin = `±${eq.margin}${unitSuffix(m)}`;
      return {
        metric: m,
        chip: 'equivalent',
        sentence: firstThatFits([
          ...withNames(e.a, e.b, (a, b) => [`${a} and ${b} are equivalent within ${margin} on ${m.plain}: ${nums}, ${cases}.`]),
          `Equivalent within ${margin} on ${m.plain}: ${nums}, ${cases}.`,
          `Equivalent within ${margin} on ${m.plain}: ${nums}.`,
        ]),
        evidence: e,
      };
    }
  }

  const excludesZero = e.ciLow > 0 || e.ciHigh < 0;
  if (excludesZero && e.significant) {
    const aHigher = e.ciLow > 0;
    const aBetter = m.higherIsBetter ? aHigher : !aHigher;
    const better = aBetter ? e.a : e.b;
    const worse = aBetter ? e.b : e.a;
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
      sentence: firstThatFits(
        withNames(better, worse, (x, y) => [
          `${x} ${m.betterPhrase} than ${y}: ${nums} across ${cases}.`,
          `${x} ${m.betterPhrase}: ${nums} across ${cases}.`,
          `${x} ${m.betterPhrase}: ${nums}.`,
        ]),
      ),
      evidence: e,
    };
  }

  const d = decimalsFor(m.decimals, e.ciLow, e.ciHigh, false);
  const nums = `${numberLead(m)}${signed(e.meanDiff, d)}${unitSuffix(m)}, ${ciLabel(e.ciLevel)} ${signed(e.ciLow, d)} to ${signed(e.ciHigh, d)}, ${cases}`;
  const lostToCorrection = excludesZero && e.family > 1 && e.correction !== 'none';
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
 * "better:<model>", "equivalent:<margin>" or "no-difference"; too-few measures
 * have no outcome. Measures with the same outcome agree.
 */
function outcome(v: MetricVerdict): string | null {
  if (v.chip === 'too-few') return null;
  if (v.chip === 'clear') return `better:${v.better!}`;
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

function correctionText(e: MetricEvidence): string {
  if (e.family <= 1 || e.correction === 'none') {
    return e.family > 1 ? `no correction for ${e.family} comparisons` : '';
  }
  const name = e.correction === 'holm' ? 'Holm' : 'Benjamini–Hochberg';
  return `${name} correction for ${e.family} comparisons`;
}

/** "How we decided", for the primary measure. */
function detailFor(primary: MetricVerdict, contextMeasures: number): string {
  const e = primary.evidence;
  const parts: string[] = [];
  if (e.n < 2 || !finite(e.meanDiff, e.ciLow, e.ciHigh)) {
    parts.push(e.reason ? `No paired test ran: ${e.reason}` : 'No paired test ran.');
  } else {
    const corr = correctionText(e);
    parts.push(
      `Paired t-test on the same ${count(e.n, 'case')}${corr ? `, ${corr}` : ''}, ${pClause(e.p, { digits: pDigitsFor(e.alpha) })} (α\u00a0${e.alpha}).`,
    );
    if (e.ciSource === 'patient-bootstrap') {
      parts.push(`The interval is a patient-level bootstrap over ${count(e.clusters ?? 0, 'patient')}.`);
    }
    if (primary.chip === 'too-few') {
      parts.push(`The test is in the details below; a verdict needs ${MIN_VERDICT_CASES} cases.`);
    }
    if (primary.chip === 'equivalent' && e.equivalence) {
      parts.push(`Equivalence by two one-sided tests (TOST) with margin ±${e.equivalence.margin}.`);
      if (e.significant && (e.ciLow > 0 || e.ciHigh < 0)) parts.push('The models differ, but by less than the margin.');
    }
    if (primary.lostToCorrection) {
      parts.push('The interval excludes 0, but not after the correction.');
    } else if (primary.chip === 'none' && (e.ciLow > 0 || e.ciHigh < 0)) {
      parts.push('The interval excludes 0, but the paired t-test does not.');
    }
  }
  if (contextMeasures > 0) parts.push('Other measures are context, not corrected for testing several measures.');
  return parts.join(' ');
}

/**
 * The verdict for one pair of models over one or more measures. The first
 * measure is the primary one; it sets the chip.
 */
export function verdict(evidence: readonly MetricEvidence[]): Verdict {
  if (evidence.length === 0) throw new Error('verdict: give at least one measure.');
  const perMetric = evidence.map(metricVerdict);
  const primary = perMetric[0]!;
  const others = perMetric.slice(1);
  const primaryOutcome = outcome(primary);
  const mixed =
    primaryOutcome !== null && others.some((v) => outcome(v) !== null && outcome(v) !== primaryOutcome);
  return {
    chip: primary.chip,
    sentence: mixed ? mixedSentence(perMetric) : primary.sentence,
    detail: detailFor(primary, others.filter((v) => v.chip !== 'too-few').length),
    perMetric,
    mixed,
  };
}

// --- from the app's comparison objects ------------------------------------------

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
  const a = name(flip ? c.b : c.a);
  const b = name(flip ? c.a : c.b);
  const s = flip ? -1 : 1;
  const t = c.test;
  const common = { metric: ctx.metric, a, b, alpha: ctx.alpha, correction: ctx.adjust, family: ctx.family };
  if (!t) {
    return {
      ...common,
      n: c.alignment.n,
      meanA: NaN,
      meanB: NaN,
      meanDiff: NaN,
      ciLow: NaN,
      ciHigh: NaN,
      ciLevel: 1 - ctx.alpha,
      ciSource: 't',
      significant: false,
      p: NaN,
      ...(c.error ? { reason: c.error } : {}),
    };
  }
  const boot = c.clusterBootstrap;
  const lo = boot ? boot.ciLow : t.ciLow;
  const hi = boot ? boot.ciHigh : t.ciHigh;
  const out: MetricEvidence = {
    ...common,
    n: t.n,
    meanA: flip ? t.meanB : t.meanA,
    meanB: flip ? t.meanA : t.meanB,
    meanDiff: s * t.meanDiff,
    ciLow: flip ? -hi : lo,
    ciHigh: flip ? -lo : hi,
    ciLevel: 1 - ctx.alpha,
    ciSource: boot ? 'patient-bootstrap' : 't',
    ...(boot ? { clusters: boot.clusters } : {}),
    significant: c.significant,
    p: c.pAdjusted,
  };
  if (ctx.margin !== undefined && ctx.margin > 0 && c.tost) {
    out.equivalence = {
      margin: ctx.margin,
      ciLow: flip ? -c.tost.ciHigh : c.tost.ciLow,
      ciHigh: flip ? -c.tost.ciLow : c.tost.ciHigh,
      ciLevel: 1 - 2 * ctx.alpha,
      equivalent: c.tost.equivalent,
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
  return lb.comparisons.filter((c) => c.test !== null).length;
}

/**
 * The pair the answer is about. Two models: that pair. All pairs: the first
 * and second ranked. Each vs baseline: the best-ranked model against the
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

export type RankChip = 'best' | 'similar' | 'worse' | 'too-few';

export const RANK_CHIP_LABEL: Record<RankChip, string> = {
  best: 'Best',
  similar: 'Similar',
  worse: 'Worse',
  'too-few': 'Too few cases',
};

/**
 * A chip per leaderboard row against the top-ranked model, read from the
 * all-pairs comparisons the leaderboard already holds, with the same rules as
 * the verdict. Null when they are not there (each-vs-baseline mode) or for
 * fewer than 3 models. A row whose comparison contradicts the ranking (the
 * lower-ranked model is clearly better on the shared cases) gets no chip.
 */
export function rankChips(
  lb: Leaderboard,
  mode: 'all-pairs' | 'vs-baseline',
  ctx: { metric: MetricInfo; margin?: number },
): Map<string, RankChip | null> | null {
  if (mode !== 'all-pairs' || lb.rows.length < 3) return null;
  const best = lb.rows[0]!.id;
  const family = familySize(lb);
  const out = new Map<string, RankChip | null>([[best, 'best']]);
  for (const row of lb.rows.slice(1)) {
    const c = findPair(lb, best, row.id);
    if (!c) {
      out.set(row.id, null);
      continue;
    }
    const v = metricVerdict(
      evidenceFromPair(c, { metric: ctx.metric, alpha: lb.alpha, adjust: lb.adjust, family, margin: ctx.margin, orient: { a: best, b: row.id } }),
    );
    out.set(
      row.id,
      v.chip === 'too-few' ? 'too-few' : v.chip === 'clear' ? (v.better === best ? 'worse' : null) : 'similar',
    );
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
