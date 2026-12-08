/**
 * The verdict of a saved comparison at the default settings, for its row in
 * the comparisons list: the same paired comparison the Leaderboard opens
 * with (src/components/usePairedComparison.ts: the task's per-case metric,
 * all pairs, Holm, α 0.05, no margin, no model left out), read through the
 * same answer and verdict code. Nothing new is tested.
 */

import type { BenchmarkRecord } from './types';
import { comparisonAnswer, type Answer } from './answer';
import {
  compareMetricsFor,
  defaultCompareMetric,
  metricMapsByModel,
  patientOfCase,
} from '../eval/compare-records';
import { pairedLeaderboard } from '../stats/paired-t';

const DEFAULTS = { mode: 'all-pairs', adjust: 'holm', alpha: 0.05, margin: 0 } as const;

/** The answer at the default settings, or null when there is no pair to compare. */
export function defaultAnswer(records: readonly BenchmarkRecord[]): Answer | null {
  if (records.length === 0) return null;
  const metricOptions = compareMetricsFor([...records]);
  if (metricOptions.length === 0) return null;
  const metric = defaultCompareMetric([...records], { perCase: true });
  const meta = metricOptions.find((m) => m.key === metric);
  if (!meta?.perCase) return null;
  const maps = metricMapsByModel(records, metric);
  const models = [...maps.keys()].sort();
  if (models.length < 2) return null;
  const clusterOf = patientOfCase(records);
  try {
    const lb = pairedLeaderboard(
      models.map((id) => ({ id, values: maps.get(id)! })),
      {
        mode: DEFAULTS.mode,
        baseline: models[0]!,
        higherIsBetter: meta.higherIsBetter,
        alpha: DEFAULTS.alpha,
        adjust: DEFAULTS.adjust,
        equivalenceMargin: DEFAULTS.margin,
        clusterOf,
        bootstrap: { seed: 20240501 },
      }
    );
    return comparisonAnswer({
      records,
      lb,
      metric,
      metricOptions,
      models,
      mode: DEFAULTS.mode,
      baseline: models[0]!,
      adjust: DEFAULTS.adjust,
      alpha: DEFAULTS.alpha,
      margin: DEFAULTS.margin,
      clusterOf,
    });
  } catch {
    return null;
  }
}
