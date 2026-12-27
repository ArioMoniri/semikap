/**
 * AI-versus-reader concordance for monitoring records.
 *
 * Extends the benchmark concordance (string agreement + Wilson CI) with the
 * statistics a registry-style monitoring report needs: the 2×2 table, overall
 * agreement, Cohen's kappa with its asymptotic SE, weighted kappa for graded
 * outputs, PABAK, positive and negative percent agreement (PPA/NPA) with
 * Wilson CIs, both discordance lists, and a per-month or per-ISO-week series.
 *
 * PPA and NPA are sensitivity and specificity against the reference. When the
 * reference is the radiologist's read they measure agreement with the report,
 * not clinical accuracy.
 */

import { wilsonInterval } from '../benchmark/concordance';
import type { MonitorRecord } from './schema';
import type { Estimate } from './stats';

const Z_95 = 1.959963984540054;

/** Which label the AI output is compared against. */
export type ReferenceKind = 'read' | 'truth';

/**
 * What a failed AI output counts as. 'as-miss' (the default for agreement):
 * a failure is an AI-negative call, so on a reference-positive exam it is a
 * miss (intention to diagnose; for triage, no result means no alert).
 * 'exclude': failures are left out, as a sensitivity analysis.
 * Indeterminate outputs are left out either way.
 */
export type FailureHandling = 'as-miss' | 'exclude';
export const DEFAULT_FAILURE_HANDLING: FailureHandling = 'as-miss';

/** 2×2 table: a = AI+/ref+, b = AI+/ref−, c = AI−/ref+, d = AI−/ref−. */
export interface TwoByTwo {
  a: number;
  b: number;
  c: number;
  d: number;
}

export interface BinaryPair {
  accessionNumber: string;
  ai: 0 | 1;
  ref: 0 | 1;
  record: MonitorRecord;
}

export interface ExclusionCounts {
  aiIndeterminate: number;
  /** Failed AI outputs: left out with 'exclude', counted as AI-negative with 'as-miss'. */
  aiFailed: number;
  referenceUncertain: number;
  referenceMissing: number;
}

/** A proportion with its numerator, denominator and Wilson 95% CI. */
export interface Proportion extends Estimate {
  x: number;
  n: number;
}

export interface KappaResult {
  kappa: number;
  /** Asymptotic standard error (non-null variance, as statsmodels `std_kappa`). */
  se: number;
  low: number;
  high: number;
}

/** Proportion x/n with a Wilson interval; NaN when n is 0. */
export function proportion(x: number, n: number): Proportion {
  const ci = wilsonInterval(x, n);
  return { x, n, estimate: n > 0 ? x / n : NaN, low: ci.low, high: ci.high };
}

/**
 * Keep the records where both sides are binary. Indeterminate AI outputs and
 * uncertain or missing reference labels are excluded and counted. Failed AI
 * outputs are excluded too unless `failures` is 'as-miss', when they count
 * as AI-negative (and `excluded.aiFailed` counts those with a usable reference).
 * The default here stays 'exclude' for the drift and registry checks; the
 * agreement summaries ({@link monitorConcordance}, {@link concordanceSeries})
 * default to {@link DEFAULT_FAILURE_HANDLING}.
 */
export function binaryPairs(
  records: readonly MonitorRecord[],
  reference: ReferenceKind = 'read',
  failures: FailureHandling = 'exclude',
): { pairs: BinaryPair[]; excluded: ExclusionCounts } {
  const excluded: ExclusionCounts = { aiIndeterminate: 0, aiFailed: 0, referenceUncertain: 0, referenceMissing: 0 };
  const pairs: BinaryPair[] = [];
  for (const r of records) {
    if (r.aiResult.result === 'indeterminate') {
      excluded.aiIndeterminate++;
      continue;
    }
    const failed = r.aiResult.result === 'failed';
    if (failed && failures === 'exclude') {
      excluded.aiFailed++;
      continue;
    }
    const ref = reference === 'read' ? r.read?.result : r.truth?.result;
    if (ref === undefined) {
      excluded.referenceMissing++;
      continue;
    }
    if (ref === 'uncertain') {
      excluded.referenceUncertain++;
      continue;
    }
    if (failed) excluded.aiFailed++;
    pairs.push({ accessionNumber: r.accessionNumber, ai: r.aiResult.result === 'positive' ? 1 : 0, ref: ref === 'positive' ? 1 : 0, record: r });
  }
  return { pairs, excluded };
}

function tableOf(pairs: readonly { ai: 0 | 1; ref: 0 | 1 }[]): TwoByTwo {
  const t: TwoByTwo = { a: 0, b: 0, c: 0, d: 0 };
  for (const p of pairs) {
    if (p.ai === 1 && p.ref === 1) t.a++;
    else if (p.ai === 1) t.b++;
    else if (p.ref === 1) t.c++;
    else t.d++;
  }
  return t;
}

function nanKappa(): KappaResult {
  return { kappa: NaN, se: NaN, low: NaN, high: NaN };
}

function finishKappa(kappa: number, variance: number): KappaResult {
  const se = variance >= 0 ? Math.sqrt(variance) : NaN;
  return { kappa, se, low: kappa - Z_95 * se, high: kappa + Z_95 * se };
}

/**
 * Cohen's kappa for a k×k table (rows = AI, columns = reference) with the
 * Fleiss–Cohen–Everitt asymptotic variance, as statsmodels `cohens_kappa`.
 */
export function cohenKappa(table: readonly (readonly number[])[]): KappaResult {
  const k = table.length;
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0) return nanKappa();
  const row = table.map((r) => r.reduce((a, b) => a + b, 0) / n);
  const col = Array.from({ length: k }, (_, j) => table.reduce((s, r) => s + r[j]!, 0) / n);
  let po = 0;
  let pe = 0;
  for (let i = 0; i < k; i++) {
    po += table[i]![i]! / n;
    pe += row[i]! * col[i]!;
  }
  if (pe === 1) return nanKappa();
  const kappa = (po - pe) / (1 - pe);
  let termA = 0;
  let termB = 0;
  for (let i = 0; i < k; i++) {
    termA += (table[i]![i]! / n) * (1 - (row[i]! + col[i]!) * (1 - kappa)) ** 2;
    for (let j = 0; j < k; j++) {
      if (i !== j) termB += (table[i]![j]! / n) * (col[i]! + row[j]!) ** 2;
    }
  }
  termB *= (1 - kappa) ** 2;
  const termC = (kappa - pe * (1 - kappa)) ** 2;
  return finishKappa(kappa, (termA + termB - termC) / (1 - pe) ** 2 / n);
}

/**
 * Weighted kappa for ordered categories (index order), with linear |i−j|/(k−1)
 * or quadratic ((i−j)/(k−1))² disagreement weights and the SAS/statsmodels
 * asymptotic variance.
 */
export function weightedKappa(table: readonly (readonly number[])[], weights: 'linear' | 'quadratic'): KappaResult {
  const k = table.length;
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0 || k < 2) return nanKappa();
  const dis = (i: number, j: number): number =>
    weights === 'linear' ? Math.abs(i - j) / (k - 1) : ((i - j) / (k - 1)) ** 2;
  const row = table.map((r) => r.reduce((a, b) => a + b, 0) / n);
  const col = Array.from({ length: k }, (_, j) => table.reduce((s, r) => s + r[j]!, 0) / n);
  let obs = 0;
  let exp = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      obs += dis(i, j) * table[i]![j]!;
      exp += dis(i, j) * row[i]! * col[j]!;
    }
  }
  if (exp === 0) return nanKappa();
  const kappa = 1 - obs / n / exp;
  // Agreement weights w = 1 − disagreement weight.
  const w = (i: number, j: number): number => 1 - dis(i, j);
  const wRow = Array.from({ length: k }, (_, i) => col.reduce((s, c, j) => s + c * w(i, j), 0));
  const wCol = Array.from({ length: k }, (_, j) => row.reduce((s, r, i) => s + r * w(i, j), 0));
  let agreeExp = 0;
  let termA = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      agreeExp += w(i, j) * row[i]! * col[j]!;
      termA += (table[i]![j]! / n) * (w(i, j) - (wCol[j]! + wRow[i]!) * (1 - kappa)) ** 2;
    }
  }
  const variance = (termA - (kappa - agreeExp * (1 - kappa)) ** 2) / ((1 - agreeExp) ** 2 * n);
  return finishKappa(kappa, variance);
}

/** Prevalence- and bias-adjusted kappa, 2·p_o − 1. */
function pabak(t: TwoByTwo): number {
  const n = t.a + t.b + t.c + t.d;
  return n > 0 ? (2 * (t.a + t.d)) / n - 1 : NaN;
}

export interface ConcordanceSummary {
  reference: ReferenceKind;
  /** How failed AI outputs were handled; `excluded.aiFailed` counts them. */
  failures: FailureHandling;
  n: number;
  table: TwoByTwo;
  agreement: Proportion;
  /** Positive percent agreement a/(a+c): sensitivity against the reference. */
  ppa: Proportion;
  /** Negative percent agreement d/(b+d): specificity against the reference. */
  npa: Proportion;
  aiPositiveRate: Proportion;
  referencePositiveRate: Proportion;
  kappa: KappaResult;
  pabak: number;
  aiPositiveReferenceNegative: string[];
  aiNegativeReferencePositive: string[];
  excluded: ExclusionCounts;
}

function summarisePairs(
  pairs: readonly BinaryPair[],
  excluded: ExclusionCounts,
  reference: ReferenceKind,
  failures: FailureHandling,
): ConcordanceSummary {
  const t = tableOf(pairs);
  const n = t.a + t.b + t.c + t.d;
  return {
    reference,
    failures,
    n,
    table: t,
    agreement: proportion(t.a + t.d, n),
    ppa: proportion(t.a, t.a + t.c),
    npa: proportion(t.d, t.b + t.d),
    aiPositiveRate: proportion(t.a + t.b, n),
    referencePositiveRate: proportion(t.a + t.c, n),
    kappa: cohenKappa([
      [t.a, t.b],
      [t.c, t.d],
    ]),
    pabak: pabak(t),
    aiPositiveReferenceNegative: pairs.filter((p) => p.ai === 1 && p.ref === 0).map((p) => p.accessionNumber),
    aiNegativeReferencePositive: pairs.filter((p) => p.ai === 0 && p.ref === 1).map((p) => p.accessionNumber),
    excluded,
  };
}

/**
 * Full concordance summary of AI output against the read (default) or truth.
 * Failed AI outputs count as misses unless `failures` is 'exclude'.
 */
export function monitorConcordance(
  records: readonly MonitorRecord[],
  opts: { reference?: ReferenceKind; failures?: FailureHandling } = {},
): ConcordanceSummary {
  const reference = opts.reference ?? 'read';
  const failures = opts.failures ?? DEFAULT_FAILURE_HANDLING;
  const { pairs, excluded } = binaryPairs(records, reference, failures);
  return summarisePairs(pairs, excluded, reference, failures);
}

export interface OrdinalAgreement {
  n: number;
  /** Grades in the table: 0 .. levels-1. */
  grades: number[];
  /** Scale size declared in `ai.ordinalLevels`, when any record declares one. */
  declaredLevels?: number;
  table: number[][];
  unweighted: KappaResult;
  linear: KappaResult;
  quadratic: KappaResult;
}

/**
 * Agreement between graded AI output (`ai.ordinal`) and graded read
 * (`read.ordinal`). The table covers the whole scale, 0 .. levels-1, so a
 * grade nobody used still counts in the disagreement weights. The scale is
 * `ai.ordinalLevels` when declared (the largest declaration wins), otherwise
 * 0 up to the highest grade observed.
 */
export function ordinalAgreement(records: readonly MonitorRecord[]): OrdinalAgreement {
  const pairs: [number, number][] = [];
  let declared: number | undefined;
  for (const r of records) {
    if (r.aiResult.ordinal !== undefined && r.read?.ordinal !== undefined) {
      pairs.push([r.aiResult.ordinal, r.read.ordinal]);
      if (r.aiResult.ordinalLevels !== undefined) declared = Math.max(declared ?? 0, r.aiResult.ordinalLevels);
    }
  }
  const maxSeen = pairs.reduce((m, [x, y]) => Math.max(m, x, y), -1);
  const levels = Math.max(declared ?? 0, maxSeen + 1);
  const grades = Array.from({ length: levels }, (_, i) => i);
  const table = grades.map(() => grades.map(() => 0));
  for (const [x, y] of pairs) table[x]![y]!++;
  return {
    n: pairs.length,
    grades,
    ...(declared !== undefined ? { declaredLevels: declared } : {}),
    table,
    unweighted: cohenKappa(table),
    linear: weightedKappa(table, 'linear'),
    quadratic: weightedKappa(table, 'quadratic'),
  };
}

export type PeriodUnit = 'month' | 'week';

/** Calendar month ("2024-03") or ISO 8601 week ("2024-W09") of a date, in UTC. */
export function periodKey(iso: string, unit: PeriodUnit): string {
  const t = new Date(iso);
  if (unit === 'month') return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
  // ISO week: the week containing the year's first Thursday is week 1.
  const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export interface PeriodPoint {
  period: string;
  n: number;
  agreement: Proportion;
  ppa: Proportion;
  npa: Proportion;
  aiPositiveRate: Proportion;
  kappa: KappaResult;
}

/** Concordance per calendar month or ISO week of the exam date, oldest first. */
export function concordanceSeries(
  records: readonly MonitorRecord[],
  opts: { period?: PeriodUnit; reference?: ReferenceKind; failures?: FailureHandling } = {},
): PeriodPoint[] {
  const unit = opts.period ?? 'month';
  const reference = opts.reference ?? 'read';
  const failures = opts.failures ?? DEFAULT_FAILURE_HANDLING;
  const { pairs } = binaryPairs(records, reference, failures);
  const groups = new Map<string, BinaryPair[]>();
  for (const p of pairs) {
    const key = periodKey(p.record.examDate, unit);
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }
  return [...groups.keys()].sort().map((period) => {
    const s = summarisePairs(groups.get(period)!, { aiIndeterminate: 0, aiFailed: 0, referenceUncertain: 0, referenceMissing: 0 }, reference, failures);
    return { period, n: s.n, agreement: s.agreement, ppa: s.ppa, npa: s.npa, aiPositiveRate: s.aiPositiveRate, kappa: s.kappa };
  });
}
