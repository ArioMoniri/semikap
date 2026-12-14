/**
 * The comparison's two models within each subgroup: the same paired test and
 * verdict rules as the comparison itself, run on the group's shared cases only.
 *
 * Exploratory: each group is tested on its own, with no correction for testing
 * many groups. A group below the verdict's minimum units reads "Too few cases"
 * and carries no interval.
 */
import type { BenchmarkRecord } from './types';
import { bucketOf, type SubgroupKey } from './subgroup';
import { pairedLeaderboardOf } from './comparison-verdict';
import { evidenceFromPair, familySize, findPair, metricInfo, metricVerdict, type MetricVerdict } from './verdict';
import {
  casePairing,
  metricMapsByModel,
  patientOfCase,
  recordModelKey,
  type CompareMetricInfo,
} from '../eval/compare-records';
import type { Adjustment } from '../stats/paired-t';

export interface SubgroupPair {
  /** The group's value ("CT", "unknown"). */
  key: string;
  /** Cases in the group that both models scored. */
  n: number;
  /** Null when no test could run (fewer than 2 shared cases). */
  verdict: MetricVerdict | null;
}

/**
 * Pair `a` − `b` on `metric` within each group of `groupBy`. Cases are keyed
 * as the comparison keys them (casePairing), so siteA's and siteB's case001
 * are two cases; a case's group is read from its first record.
 */
export function subgroupPairs(
  records: readonly BenchmarkRecord[],
  groupBy: SubgroupKey,
  opts: {
    pair: { a: string; b: string };
    metric: CompareMetricInfo;
    alpha: number;
    adjust: Adjustment;
    margin: number;
    nameOf?: (id: string) => string;
  },
): SubgroupPair[] {
  const { a, b } = opts.pair;
  const maps = metricMapsByModel(records, opts.metric.key);
  const A = maps.get(a);
  const B = maps.get(b);
  if (!A || !B) return [];
  const keyOf = casePairing(records);
  const groupOf = new Map<string, string>();
  for (const r of records) {
    const m = recordModelKey(r);
    if (m !== a && m !== b) continue;
    const k = keyOf(r, r.case.caseId);
    if (!groupOf.has(k)) groupOf.set(k, bucketOf(r, groupBy));
  }
  const members = new Map<string, Set<string>>();
  for (const [k, g] of groupOf) {
    if (!members.has(g)) members.set(g, new Set());
    members.get(g)!.add(k);
  }
  const clusterOf = patientOfCase(records);
  const info = metricInfo(opts.metric.key, opts.metric.label, opts.metric.higherIsBetter);
  const within = (m: ReadonlyMap<string, number>, keys: Set<string>) => new Map([...m].filter(([k]) => keys.has(k)));
  return [...members]
    .sort(([x], [y]) => (x === 'unknown' ? 1 : y === 'unknown' ? -1 : x.localeCompare(y)))
    .map(([key, keys]) => {
      const subA = within(A, keys);
      const subB = within(B, keys);
      const n = [...subA.keys()].filter((k) => subB.has(k)).length;
      let verdict: MetricVerdict | null = null;
      try {
        const lb = pairedLeaderboardOf(new Map([[a, subA], [b, subB]]), clusterOf, {
          models: [a, b],
          mode: 'all-pairs',
          baseline: a,
          higherIsBetter: opts.metric.higherIsBetter,
          adjust: opts.adjust,
          alpha: opts.alpha,
          margin: opts.margin,
        });
        const c = findPair(lb, a, b);
        if (c) {
          verdict = metricVerdict(
            evidenceFromPair(c, {
              metric: info,
              alpha: lb.alpha,
              adjust: lb.adjust,
              family: familySize(lb),
              margin: opts.margin,
              orient: opts.pair,
              ...(opts.nameOf ? { nameOf: opts.nameOf } : {}),
            }),
          );
        }
      } catch {
        verdict = null;
      }
      return { key, n, verdict };
    });
}
