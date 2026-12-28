/**
 * How the results page words the plan's pre-specified subgroup comparison
 * (#258 slice S4; evaluation review §2.3; medical review §2 and P4).
 *
 * The plan compares group B (the subgroup, for example dense breasts) with
 * group A (the comparison group) as the difference B − A, with a margin δ.
 * The verdict is the first of these that applies, in this fixed order:
 *   1. Not enough data: either group has fewer than `minN` units in the
 *      measure's denominator (reference-positive units for sensitivity).
 *   2. "Lower in B by more than δ": the whole interval is below −δ.
 *   3. "No shortfall larger than δ in B": the whole interval is above −δ.
 *   4. "Inconclusive for B": otherwise; the interval crosses −δ.
 * A bound exactly at −δ is not "the whole interval", so it is inconclusive.
 * If the interval excludes 0 a note says so; that never changes the verdict.
 * The interval is the one the plan names (Newcombe for independent groups, or
 * the cluster bootstrap). Never "no difference" and never "the same".
 *
 * Only the subgroup the locked plan declares has results (`StudyResults.subgroup`),
 * so only it can get a verdict; the exploratory subgroup views never do.
 * Decision 1 applies as for the primary endpoint: a version whose results may
 * carry no verdict gets the fixed withheld line.
 *
 * Pure module: no DOM, no storage.
 */
import type { SubgroupPlan } from '../plan/plan';
import { count, ofCount } from '../ui/format';
import type { ResultUnit, SubgroupAnalysis, SubgroupGroupResult, SubgroupResults } from './engine';
import { ciLevel, fixed, noSpread, VERDICT_HEADLINES, type Shown } from './format';

export type SubgroupVerdictKind = 'not-enough-data' | 'lower' | 'no-shortfall' | 'inconclusive' | 'not-estimable' | 'withheld';

/** The headlines that name no group or margin. */
export const SUBGROUP_FIXED_HEADLINES = {
  'not-enough-data': 'Not enough data',
  'not-estimable': 'No verdict: the subgroup difference could not be estimated',
  withheld: VERDICT_HEADLINES.withheld,
} as const;

export interface SubgroupVerdict {
  kind: SubgroupVerdictKind;
  headline: string;
  /** The interval against the margin, or the group that is too small; null when withheld. */
  detail: string | null;
  /** The significance note when the interval excludes 0; null otherwise. */
  note: string | null;
}

const MINUS = '\u2212';
const plural = (u: ResultUnit) => `${u}s`;

/** A group as the page names it: "density = D". */
export const groupName = (field: string, value: string) => `${field} = ${value}`;

/** A margin in percentage points, at most one decimal: 0.1 → "10 percentage points". */
function points(margin: number): string {
  return `${Number((margin * 100).toFixed(1))} percentage points`;
}

const signedPoints = (v: number) => fixed(v * 100, 1, true);

/** "95 percent", for wording shown before the lock (where a percent sign would read as a result). */
const levelWords = (alpha: number) => ciLevel(alpha).replace('%', ' percent');

/** The fixed rule, in its fixed order. `low` and `high` bound the plan's interval of B − A. */
export function subgroupRule(x: {
  nA: number;
  nB: number;
  minN: number;
  margin: number;
  low: number | null;
  high: number | null;
}): Exclude<SubgroupVerdictKind, 'withheld'> {
  if (x.nA < x.minN || x.nB < x.minN) return 'not-enough-data';
  if (x.low === null || x.high === null || !Number.isFinite(x.low) || !Number.isFinite(x.high)) return 'not-estimable';
  if (x.high < -x.margin) return 'lower';
  if (x.low > -x.margin) return 'no-shortfall';
  return 'inconclusive';
}

/** The verdict headline for a kind. `subgroup` is group B's name. */
export function subgroupHeadline(kind: SubgroupVerdictKind, x: { subgroup: string; margin: number }): string {
  switch (kind) {
    case 'lower':
      return `Lower in ${x.subgroup} by more than ${points(x.margin)}`;
    case 'no-shortfall':
      return `No shortfall larger than ${points(x.margin)} in ${x.subgroup}`;
    case 'inconclusive':
      return `Inconclusive for ${x.subgroup}`;
    default:
      return SUBGROUP_FIXED_HEADLINES[kind];
  }
}

/** The note added when the interval excludes 0; null when it does not, or there is no interval. */
export function significanceNote(low: number | null, high: number | null, alpha: number): string | null {
  if (low === null || high === null) return null;
  if (!(low > 0 || high < 0)) return null;
  return `The interval excludes 0: the difference is statistically significant at α = ${alpha}. This does not change the verdict.`;
}

function methodWords(interval: SubgroupPlan['interval'], resampled: 'patient' | 'unit', unit: ResultUnit): string {
  return interval === 'newcombe-independent' ? 'Newcombe hybrid score, independent groups' : `${resampled === 'patient' ? 'patient' : unit} bootstrap`;
}

/**
 * The rule in words, verbatim: the comparison, then the four outcomes in
 * order, then the significance note. Shown in the plan before the lock and
 * printed with the results. It has no percent sign.
 */
export function subgroupRuleText(
  sg: SubgroupPlan,
  ctx: { product: string; alpha: number; unit: ResultUnit; resampled: 'patient' | 'unit' },
): string[] {
  const a = groupName(sg.field, sg.groupA);
  const b = groupName(sg.field, sg.groupB);
  const m = points(sg.margin);
  const measure = sg.metric === 'sensitivity' ? 'Sensitivity' : 'Specificity';
  const den = `reference-${sg.metric === 'sensitivity' ? 'positive' : 'negative'} ${plural(ctx.unit)}`;
  return [
    `${measure} of ${ctx.product} in ${b} (group B) compared with ${a} (group A): the difference B ${MINUS} A, with its two-sided ${levelWords(ctx.alpha)} interval (${methodWords(sg.interval, ctx.resampled, ctx.unit)}) and a margin of ${m}.`,
    `Not enough data, if either group has fewer than ${sg.minN} ${den}.`,
    `${subgroupHeadline('lower', { subgroup: b, margin: sg.margin })}, if the whole interval is below ${MINUS}${m}.`,
    `${subgroupHeadline('no-shortfall', { subgroup: b, margin: sg.margin })}, if the whole interval is above ${MINUS}${m}.`,
    `${subgroupHeadline('inconclusive', { subgroup: b, margin: sg.margin })}, otherwise: the interval crosses ${MINUS}${m}, so the data can neither confirm nor rule out a shortfall of ${m}.`,
    'The first rule that applies is the verdict. If the interval also excludes 0, that is noted; it never changes the verdict.',
  ];
}

/** The difference's two intervals as the page words them, the plan's first. */
function differenceIntervals(s: SubgroupResults, a: SubgroupAnalysis, alpha: number): { newcombe: string; bootstrap: string } {
  const d = a.difference;
  const bounds = (lo: number, hi: number) => `${signedPoints(lo)} to ${signedPoints(hi)} percentage points`;
  const nc = d.newcombe;
  const ncMethod = `Newcombe hybrid score, independent groups${nc.note ? `, assumes independent ${plural(s.unit)}` : ''}`;
  const newcombe = nc.low === null || nc.high === null ? 'Newcombe interval not estimable: a group has none in the denominator.' : `${ciLevel(alpha)} CI ${bounds(nc.low, nc.high)} (${ncMethod})`;
  const b = d.bootstrap;
  const bootMethod = `${b.resampled === 'patient' ? 'patient' : s.unit} bootstrap${d.stratifiedByGroup ? ', stratified by group' : ''}`;
  const bootstrap =
    !b.estimable || b.low === null || b.high === null
      ? `${bootMethod.charAt(0).toUpperCase()}${bootMethod.slice(1)} not estimable: ${b.reason ?? 'too few resamples could be used.'}`
      : `${ciLevel(alpha)} CI ${bounds(b.low, b.high)} (${bootMethod}${noSpread(b)})`;
  return { newcombe, bootstrap };
}

/** The primary interval's bounds and method, as the verdict reads them. */
function primaryBounds(s: SubgroupResults, a: SubgroupAnalysis): { low: number | null; high: number | null; method: string; reason: string | null } {
  const d = a.difference;
  if (d.primaryInterval === 'newcombe-independent') {
    return {
      low: d.newcombe.low,
      high: d.newcombe.high,
      method: `Newcombe hybrid score, independent groups${d.newcombe.note ? `, assumes independent ${plural(s.unit)}` : ''}`,
      reason: null,
    };
  }
  const b = d.bootstrap;
  return {
    low: b.estimable ? b.low : null,
    high: b.estimable ? b.high : null,
    method: `${b.resampled === 'patient' ? 'patient' : s.unit} bootstrap${d.stratifiedByGroup ? ', stratified by group' : ''}`,
    reason: b.reason,
  };
}

/**
 * The verdict on the subgroup, from the primary analysis and the plan's
 * interval. `allowed` is the version's `verdictAllowed` (decision 1).
 */
export function subgroupVerdict(s: SubgroupResults, opts: { allowed: boolean; alpha: number }): SubgroupVerdict {
  const b = groupName(s.field, s.groupB);
  const a = groupName(s.field, s.groupA);
  const head = (kind: SubgroupVerdictKind) => subgroupHeadline(kind, { subgroup: b, margin: s.margin });
  if (!opts.allowed) return { kind: 'withheld', headline: head('withheld'), detail: null, note: null };
  const an = s.analyses.find((x) => x.role === 'primary')!;
  const p = primaryBounds(s, an);
  const kind = subgroupRule({ nA: an.groupA.denominator, nB: an.groupB.denominator, minN: s.minN, margin: s.margin, low: p.low, high: p.high });
  if (kind === 'not-enough-data') {
    const small = [
      ...(an.groupA.denominator < s.minN ? [`${a} has ${count(an.groupA.denominator, s.denominatorLabel.replace(/s$/, ''), s.denominatorLabel)}`] : []),
      ...(an.groupB.denominator < s.minN ? [`${b} has ${count(an.groupB.denominator, s.denominatorLabel.replace(/s$/, ''), s.denominatorLabel)}`] : []),
    ];
    return { kind, headline: head(kind), detail: `${small.join(' and ')}; the plan needs at least ${s.minN} in each group.`, note: null };
  }
  if (kind === 'not-estimable') {
    return { kind, headline: head(kind), detail: p.reason ?? 'The interval of the difference could not be estimated.', note: null };
  }
  const m = points(s.margin);
  const clause = kind === 'lower' ? `it is below ${MINUS}${m}` : kind === 'no-shortfall' ? `it is above ${MINUS}${m}` : `it crosses ${MINUS}${m}`;
  const detail = `The ${ciLevel(opts.alpha)} interval of ${b} ${MINUS} ${a} is ${signedPoints(p.low!)} to ${signedPoints(p.high!)} percentage points (${p.method}): ${clause}.`;
  return { kind, headline: head(kind), detail, note: significanceNote(p.low, p.high, opts.alpha) };
}

/** The measure in one group: its value, its Wilson interval, and its n. */
export function showSubgroupGroup(s: SubgroupResults, g: SubgroupGroupResult, alpha: number): Shown {
  const name = groupName(s.field, g.value);
  const n = `${ofCount(g.numerator, g.denominator, s.denominatorLabel)} in ${name}; the group has ${count(g.units, s.unit)} from ${count(g.clusters, 'patient')}`;
  if (g.estimate === null || g.wilson.low === null || g.wilson.high === null) {
    return { value: 'Not estimable', interval: `Not estimable: no ${s.denominatorLabel} in ${name}.`, other: null, n, unit: s.unit };
  }
  const pct = (v: number) => `${fixed(v * 100, 1)}%`;
  return {
    value: pct(g.estimate),
    interval: `${ciLevel(alpha)} CI ${pct(g.wilson.low)} to ${pct(g.wilson.high)} (Wilson${g.wilson.note ? `, assumes independent ${plural(s.unit)}` : ''})`,
    other: null,
    n,
    unit: s.unit,
  };
}

/** The difference B − A: its value, the plan's interval first, the other beside it, and its n. */
export function showSubgroupDifference(s: SubgroupResults, a: SubgroupAnalysis, alpha: number): Shown {
  const nameA = groupName(s.field, s.groupA);
  const nameB = groupName(s.field, s.groupB);
  const n = `${a.groupB.denominator} and ${a.groupA.denominator} ${s.denominatorLabel} in ${nameB} and ${nameA}; ${count(a.groupA.units + a.groupB.units, s.unit)} from ${count(a.difference.bootstrap.clusters, 'patient')} in the two groups`;
  if (a.difference.estimate === null) {
    return { value: 'Not estimable', interval: `Not estimable: a group has no ${s.denominatorLabel}.`, other: null, n, unit: s.unit };
  }
  const { newcombe, bootstrap } = differenceIntervals(s, a, alpha);
  const ncFirst = a.difference.primaryInterval === 'newcombe-independent';
  return {
    value: `${signedPoints(a.difference.estimate)} percentage points`,
    interval: ncFirst ? newcombe : bootstrap,
    other: ncFirst ? bootstrap : newcombe,
    n,
    unit: s.unit,
  };
}
