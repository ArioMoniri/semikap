/**
 * The paired comparison's defaults and its leaderboard, shared by the
 * Leaderboard (src/components/usePairedComparison.ts, which lets you change
 * the settings) and a saved comparison's row in the list (always the
 * defaults): the task's per-case metric, all pairs, Holm, α 0.05, no margin,
 * no model left out. Also the results a saved comparison still finds, and
 * whether they changed since it was saved. Pure; tests/comparisons.test.ts.
 */

import type { BenchmarkRecord } from './types';
import { comparisonAnswer, type Answer } from './answer';
import {
  caseCount,
  compareMetricsFor,
  defaultCompareMetric,
  metricMapsByModel,
  patientOfCase,
  recordModelKey,
  type CompareMetric,
} from '../eval/compare-records';
import type { ComparisonSettings } from './freeze';
import { pairedLeaderboard, type Adjustment, type Leaderboard } from '../stats/paired-t';
import type { Comparison } from './comparisons';
import { newestPerCase } from './result-sets';

/** The paired comparison's settings before anything is changed. */
export const PAIRED_DEFAULTS = {
  mode: 'all-pairs' as 'all-pairs' | 'vs-baseline',
  adjust: 'holm' as Adjustment,
  alpha: 0.05,
  margin: 0,
};

/** One seed, so the Leaderboard and the list draw the same bootstrap samples. */
const BOOTSTRAP_SEED = 20240501;

interface PairedSettings {
  models: readonly string[];
  mode: 'all-pairs' | 'vs-baseline';
  baseline: string;
  higherIsBetter: boolean;
  adjust: Adjustment;
  alpha: number;
  margin: number;
}

/** The paired leaderboard for per-model, per-case values. Throws when no test can run. */
export function pairedLeaderboardOf(
  maps: ReadonlyMap<string, Map<string, number>>,
  clusterOf: (caseId: string) => string | undefined,
  s: PairedSettings
): Leaderboard {
  return pairedLeaderboard(
    s.models.map((id) => ({ id, values: maps.get(id)! })),
    {
      mode: s.mode,
      baseline: s.baseline,
      higherIsBetter: s.higherIsBetter,
      alpha: s.alpha,
      adjust: s.adjust,
      equivalenceMargin: s.margin,
      clusterOf,
      bootstrap: { seed: BOOTSTRAP_SEED },
    }
  );
}

/**
 * The answer at the default settings, or at a frozen comparison's settings
 * when given; null when there is no pair to compare.
 */
export function pairedAtDefaults(records: readonly BenchmarkRecord[], fixed?: ComparisonSettings | null): Answer | null {
  if (records.length === 0) return null;
  const all = [...records];
  const metricOptions = compareMetricsFor(all);
  if (metricOptions.length === 0) return null;
  const metric =
    fixed && metricOptions.some((m) => m.key === fixed.metric) ? (fixed.metric as CompareMetric) : defaultCompareMetric(all, { perCase: true });
  const meta = metricOptions.find((m) => m.key === metric);
  if (!meta?.perCase) return null;
  const maps = metricMapsByModel(records, metric);
  const models = [...maps.keys()].sort().filter((m) => !fixed?.excluded.includes(m));
  if (models.length < 2) return null;
  const clusterOf = patientOfCase(records);
  const { mode, adjust, alpha, margin } = fixed ?? PAIRED_DEFAULTS;
  const baseline = fixed && models.includes(fixed.baseline) ? fixed.baseline : models[0]!;
  try {
    const lb = pairedLeaderboardOf(maps, clusterOf, {
      models,
      mode,
      baseline,
      higherIsBetter: meta.higherIsBetter,
      adjust,
      alpha,
      margin,
    });
    return comparisonAnswer({ records, lb, metric, metricOptions, models, mode, baseline, adjust, alpha, margin, clusterOf });
  } catch {
    return null;
  }
}

/** What a saved comparison finds of its results now. */
interface BoundResults {
  /**
   * The results that count: the newest per model and case (newestPerCase),
   * as the Leaderboard counts them. The list's verdict, the page and the
   * report all read these.
   */
  records: BenchmarkRecord[];
  /** Every result it is bound to, repeated ones included (what its CSV and JSON export). */
  all: BenchmarkRecord[];
  /** How many of `all` are repeated results left out of `records`. */
  setAside: number;
  /**
   * Some of its results are gone, or they no longer cover the cases and
   * models it was saved with ("These results changed since the comparison
   * was saved"). False while it has none at all (that is "cleared").
   */
  changed: boolean;
}

/**
 * The results a saved comparison is bound to (by id, kept as saved), and of
 * them the ones that count. A comparison saved before results were kept per
 * import may be bound to two imports of one file; only the newest result per
 * model and case counts, here as on the Leaderboard.
 */
export function boundResults(c: Comparison, records: readonly BenchmarkRecord[]): BoundResults {
  const none = { records: [], all: [], setAside: 0, changed: false };
  if (c.results.store !== 'benchmark-records') return none;
  const ids = new Set(c.results.recordIds);
  const found = records.filter((r) => ids.has(r.id));
  if (found.length === 0) return none;
  const models = new Set(found.map(recordModelKey));
  const changed =
    found.length !== ids.size ||
    caseCount(found) !== c.cases ||
    models.size !== c.models.length ||
    c.models.some((m) => !models.has(m.id));
  const counted = newestPerCase(found);
  return { records: counted.records, all: found, setAside: counted.setAside, changed };
}

/** The saved comparisons that use any of these results (what clearing them would empty). */
export function comparisonsUsing(list: readonly Comparison[], records: readonly BenchmarkRecord[]): Comparison[] {
  return list.filter((c) => boundResults(c, records).records.length > 0);
}
