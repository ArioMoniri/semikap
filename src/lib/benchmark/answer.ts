/**
 * The Level 0 answer of a paired comparison (UX spec §5): which two models the
 * sentence is about, the verdict over the headline measures, and one row per
 * measure. It reuses the leaderboard the comparison already computed for the
 * selected metric and runs the same paired leaderboard (same models, mode,
 * correction and α, no margin) for up to three other per-case measures of the
 * same task. Nothing new is tested; IoU is left out unless it is the selected
 * metric (spec §5 rule 7).
 */

import type { BenchmarkRecord } from './types';
import type { CompareMetric, CompareMetricInfo } from '../eval/compare-records';
import { metricMapsByModel } from '../eval/compare-records';
import { pairedLeaderboard, type Adjustment, type Leaderboard } from '../stats/paired-t';
import {
  displayNames,
  evidenceFromPair,
  familySize,
  findPair,
  headlinePair,
  metricInfo,
  verdict,
  type Verdict,
} from './verdict';

/** Headline measures shown at most (spec §5: 1 to 4 numbers). */
const MAX_HEADLINE_MEASURES = 4;

export interface AnswerInput {
  records: readonly BenchmarkRecord[];
  /** The selected metric's leaderboard. */
  lb: Leaderboard;
  metric: CompareMetric;
  metricOptions: readonly CompareMetricInfo[];
  /** Models in the comparison (after exclusions). */
  models: readonly string[];
  mode: 'all-pairs' | 'vs-baseline';
  baseline: string;
  adjust: Adjustment;
  alpha: number;
  margin: number;
  clusterOf?: (caseId: string) => string | undefined;
}

export interface Answer {
  verdict: Verdict;
  /** Model ids; the difference is a − b. */
  pair: { a: string; b: string };
  names: { a: string; b: string };
  /** Models in the comparison. */
  models: number;
}

/** The selected metric, then other per-case measures of the same task (no IoU), up to 4. */
export function headlineMetrics(options: readonly CompareMetricInfo[], primary: CompareMetric): CompareMetricInfo[] {
  const first = options.find((m) => m.key === primary);
  if (!first) return [];
  const others = options.filter((m) => m.key !== primary && m.perCase && m.key !== 'iou' && m.task === first.task);
  return [first, ...others].slice(0, MAX_HEADLINE_MEASURES);
}

/** The answer for the comparison, or null when there is no pair to talk about. */
export function comparisonAnswer(input: AnswerInput): Answer | null {
  const pair = headlinePair(input.lb, input.mode, input.baseline);
  if (!pair) return null;
  const nameOf = displayNames(input.models);
  const measures = headlineMetrics(input.metricOptions, input.metric);
  const evidence = measures.flatMap((m, i) => {
    const lb =
      i === 0
        ? input.lb
        : (() => {
            const maps = metricMapsByModel(input.records, m.key);
            if (!input.models.every((id) => maps.has(id))) return null;
            try {
              return pairedLeaderboard(
                input.models.map((id) => ({ id, values: maps.get(id)! })),
                {
                  mode: input.mode,
                  baseline: input.baseline,
                  higherIsBetter: m.higherIsBetter,
                  alpha: input.alpha,
                  adjust: input.adjust,
                  clusterOf: input.clusterOf,
                  bootstrap: { seed: 20240501 },
                },
              );
            } catch {
              return null;
            }
          })();
    const c = lb && findPair(lb, pair.a, pair.b);
    if (!lb || !c) return [];
    return [
      evidenceFromPair(c, {
        metric: metricInfo(m.key, m.label, m.higherIsBetter),
        alpha: lb.alpha,
        adjust: lb.adjust,
        family: familySize(lb),
        // A margin is in the selected metric's unit, so it applies to that metric only.
        margin: i === 0 ? input.margin : 0,
        orient: pair,
        nameOf,
      }),
    ];
  });
  if (evidence.length === 0) return null;
  return {
    verdict: verdict(evidence),
    pair,
    names: { a: nameOf(pair.a), b: nameOf(pair.b) },
    models: input.models.length,
  };
}
