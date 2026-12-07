/**
 * Subgroup analysis with confidence intervals, for any task.
 *
 * Two generic engines — proportions (Wilson CI) and means (t CI) — take any
 * items plus a grouping function, so they work for monitoring records,
 * benchmark records (e.g. per-case Dice) or anything else. On top of them,
 * {@link monitorSubgroups} computes the monitoring metrics per scanner, site,
 * software version, age band, sex or body part.
 *
 * Rules:
 *  - Minimum n: a subgroup whose denominator is below `minN` (default 10) is
 *    reported with its n but no estimate, and is never flagged.
 *  - Flag: a subgroup is flagged when its 95% CI lies entirely below or above
 *    the overall estimate. The subgroup is part of the overall population, so
 *    this is a screening rule, not a formal test; with many subgroups some
 *    flags are expected by chance (see `tested`).
 */

import { proportion, type ReferenceKind } from './concordance';
import type { MonitorRecord } from './schema';
import { meanCI, type Estimate } from './stats';

export const DEFAULT_MIN_N = 10;

export interface SubgroupRow {
  key: string;
  /** Denominator (eligible items) in this subgroup. */
  n: number;
  /** Numerator, for proportion metrics. */
  x?: number;
  estimate: number;
  low: number;
  high: number;
  suppressed: boolean;
  flag: 'below' | 'above' | null;
}

export interface SubgroupTable {
  overall: Estimate & { n: number; x?: number };
  rows: SubgroupRow[];
  minN: number;
  /** Number of subgroups large enough to be estimated (the multiplicity). */
  tested: number;
  flagged: string[];
}

function flagOf(row: Estimate, overall: number): 'below' | 'above' | null {
  if (!Number.isFinite(overall) || !Number.isFinite(row.low) || !Number.isFinite(row.high)) return null;
  if (row.high < overall) return 'below';
  if (row.low > overall) return 'above';
  return null;
}

function finish(overall: SubgroupTable['overall'], rows: SubgroupRow[], minN: number): SubgroupTable {
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const r of rows) {
    if (r.suppressed) continue;
    r.flag = flagOf(r, overall.estimate);
  }
  return {
    overall,
    rows,
    minN,
    tested: rows.filter((r) => !r.suppressed).length,
    flagged: rows.filter((r) => r.flag !== null).map((r) => r.key),
  };
}

function groupBy<T>(items: readonly T[], keyOf: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = keyOf(it);
    const arr = m.get(k) ?? [];
    arr.push(it);
    m.set(k, arr);
  }
  return m;
}

/**
 * Proportion of `success` among `eligible` items, overall and per subgroup,
 * with Wilson 95% CIs.
 */
export function proportionSubgroups<T>(
  items: readonly T[],
  keyOf: (t: T) => string,
  def: { success: (t: T) => boolean; eligible?: (t: T) => boolean },
  opts: { minN?: number } = {},
): SubgroupTable {
  const minN = opts.minN ?? DEFAULT_MIN_N;
  const eligible = def.eligible ? items.filter(def.eligible) : [...items];
  const total = proportion(eligible.filter(def.success).length, eligible.length);
  const rows: SubgroupRow[] = [];
  for (const [key, group] of groupBy(eligible, keyOf)) {
    const x = group.filter(def.success).length;
    const n = group.length;
    if (n < minN) {
      rows.push({ key, n, x, estimate: NaN, low: NaN, high: NaN, suppressed: true, flag: null });
    } else {
      const p = proportion(x, n);
      rows.push({ key, n, x, estimate: p.estimate, low: p.low, high: p.high, suppressed: false, flag: null });
    }
  }
  return finish({ estimate: total.estimate, low: total.low, high: total.high, n: total.n, x: total.x }, rows, minN);
}

/** Mean of `value`, overall and per subgroup, with t-based 95% CIs. */
export function meanSubgroups<T>(
  items: readonly T[],
  keyOf: (t: T) => string,
  value: (t: T) => number,
  opts: { minN?: number } = {},
): SubgroupTable {
  const minN = opts.minN ?? DEFAULT_MIN_N;
  const finite = items.filter((t) => Number.isFinite(value(t)));
  const all = meanCI(finite.map(value));
  const rows: SubgroupRow[] = [];
  for (const [key, group] of groupBy(finite, keyOf)) {
    const n = group.length;
    if (n < minN) {
      rows.push({ key, n, estimate: NaN, low: NaN, high: NaN, suppressed: true, flag: null });
    } else {
      const e = meanCI(group.map(value));
      rows.push({ key, n, estimate: e.estimate, low: e.low, high: e.high, suppressed: false, flag: null });
    }
  }
  return finish({ ...all, n: finite.length }, rows, minN);
}

// ---------------------------------------------------------------------------
// Monitoring
// ---------------------------------------------------------------------------

export const SUBGROUP_FIELDS = [
  'scanner',
  'scannerModel',
  'manufacturer',
  'site',
  'softwareVersion',
  'convolutionKernel',
  'ageBand',
  'sex',
  'bodyPart',
  'modality',
] as const;
export type SubgroupField = (typeof SUBGROUP_FIELDS)[number];

export const MONITOR_METRICS = ['agreement', 'ppa', 'npa', 'aiPositiveRate'] as const;
export type MonitorMetric = (typeof MONITOR_METRICS)[number];

export const METRIC_LABELS: Record<MonitorMetric, string> = {
  agreement: 'Overall agreement',
  ppa: 'Positive percent agreement (PPA)',
  npa: 'Negative percent agreement (NPA)',
  aiPositiveRate: 'AI positive rate',
};

/** Subgroup label for a record; "scanner" joins manufacturer and model. */
export function subgroupKey(r: MonitorRecord, field: SubgroupField): string {
  if (field === 'scanner') {
    const parts = [r.manufacturer, r.scannerModel].filter((s): s is string => !!s);
    return parts.length > 0 ? parts.join(' ') : 'unknown';
  }
  const v = r[field];
  return v === undefined || v === '' ? 'unknown' : String(v);
}

interface Paired {
  r: MonitorRecord;
  ai: 0 | 1;
  ref: 0 | 1 | null;
}

/**
 * Monitoring metric per subgroup. `agreement`, `ppa` and `npa` use exams with
 * a binary AI result and a binary reference (read by default, or truth);
 * `aiPositiveRate` uses every exam with a binary AI result.
 */
export function monitorSubgroups(
  records: readonly MonitorRecord[],
  field: SubgroupField,
  metric: MonitorMetric,
  opts: { reference?: ReferenceKind; minN?: number } = {},
): SubgroupTable {
  const reference = opts.reference ?? 'read';
  const items: Paired[] = [];
  for (const r of records) {
    if (r.ai.result !== 'positive' && r.ai.result !== 'negative') continue;
    const label = reference === 'read' ? r.read?.result : r.truth?.result;
    const ref = label === 'positive' ? 1 : label === 'negative' ? 0 : null;
    items.push({ r, ai: r.ai.result === 'positive' ? 1 : 0, ref });
  }
  const keyOf = (p: Paired) => subgroupKey(p.r, field);
  const m = { minN: opts.minN };
  switch (metric) {
    case 'aiPositiveRate':
      return proportionSubgroups(items, keyOf, { success: (p) => p.ai === 1 }, m);
    case 'agreement':
      return proportionSubgroups(items, keyOf, { eligible: (p) => p.ref !== null, success: (p) => p.ai === p.ref }, m);
    case 'ppa':
      return proportionSubgroups(items, keyOf, { eligible: (p) => p.ref === 1, success: (p) => p.ai === 1 }, m);
    case 'npa':
      return proportionSubgroups(items, keyOf, { eligible: (p) => p.ref === 0, success: (p) => p.ai === 0 }, m);
  }
}
