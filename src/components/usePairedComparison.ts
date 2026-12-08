/**
 * State of the Leaderboard's paired comparison, shared by its answer
 * (ComparisonAnswer, Level 0) and its details (ModelComparePanel, Levels 2–3).
 */

import { useCallback, useMemo, useState } from 'react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import {
  compareMetricsFor,
  defaultCompareMetric,
  metricMapsByModel,
  patientOfCase,
  type CompareMetric,
} from '../lib/eval/compare-records';
import type { Adjustment } from '../lib/stats/paired-t';
import { PAIRED_DEFAULTS, pairedLeaderboardOf } from '../lib/benchmark/comparison-verdict';
import { comparisonAnswer, type Answer } from '../lib/benchmark/answer';

function alphaValid(alpha: number): boolean {
  return alpha > 0 && alpha < 0.5;
}

/** Settings and results of the paired comparison, shared by its answer and its details. */
export type PairedComparison = ReturnType<typeof usePairedComparison>;

/**
 * State of the paired comparison: metric, comparisons, correction, α, margin and
 * excluded models, and the leaderboard they give. Lifted out of the panel so the
 * page's answer (ComparisonAnswer) reads the same results the details show.
 */
export function usePairedComparison(records: BenchmarkRecord[]) {
  // Starts on the task's metric (Dice for segmentation, per-case Brier for classification runs).
  const metricOptions = useMemo(() => compareMetricsFor(records), [records]);
  const [picked, setMetric] = useState<CompareMetric | null>(null);
  const metric = picked && metricOptions.some((m) => m.key === picked) ? picked : defaultCompareMetric(records, { perCase: true });
  const [mode, setMode] = useState<'all-pairs' | 'vs-baseline'>(PAIRED_DEFAULTS.mode);
  const [baseline, setBaseline] = useState('');
  const [adjust, setAdjust] = useState<Adjustment>(PAIRED_DEFAULTS.adjust);
  const [alpha, setAlpha] = useState(PAIRED_DEFAULTS.alpha);
  const [margin, setMargin] = useState(PAIRED_DEFAULTS.margin);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  const meta = metricOptions.find((m) => m.key === metric)!;
  const maps = useMemo(() => metricMapsByModel(records, metric), [records, metric]);
  const clusterOf = useMemo(() => patientOfCase(records), [records]);
  const allModels = useMemo(() => [...maps.keys()].sort(), [maps]);
  const models = useMemo(() => allModels.filter((m) => !excluded.has(m)), [allModels, excluded]);
  const base = models.includes(baseline) ? baseline : (models[0] ?? '');
  const alphaOk = alphaValid(alpha);

  const { lb, error } = useMemo(() => {
    if (models.length < 2 || !alphaOk || !meta.perCase) return { lb: null, error: null };
    try {
      return {
        lb: pairedLeaderboardOf(maps, clusterOf, {
          models,
          mode,
          baseline: base,
          higherIsBetter: meta.higherIsBetter,
          alpha,
          adjust,
          margin,
        }),
        error: null,
      };
    } catch (e) {
      return { lb: null, error: (e as Error).message };
    }
  }, [maps, models, mode, base, meta.higherIsBetter, meta.perCase, alpha, alphaOk, adjust, margin, clusterOf]);

  const toggle = useCallback((m: string) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(m)) next.delete(m);
      else next.add(m);
      return next;
    });
  }, []);

  // One object per change, so a memoised view of it skips work when nothing changed.
  return useMemo(
    () => ({
      records,
      metricOptions,
      metric,
      setMetric,
      meta,
      mode,
      setMode,
      base,
      setBaseline,
      adjust,
      setAdjust,
      alpha,
      setAlpha,
      alphaOk,
      margin,
      setMargin,
      excluded,
      toggle,
      allModels,
      models,
      clusterOf,
      lb,
      error,
    }),
    [records, metricOptions, metric, meta, mode, base, adjust, alpha, alphaOk, margin, excluded, toggle, allModels, models, clusterOf, lb, error]
  );
}

/**
 * The Level 0 answer for the paired comparison, computed only while `active`
 * (the page is shown; hidden pages stay mounted).
 */
export function useComparisonAnswer(paired: PairedComparison, active: boolean): Answer | null {
  const { records, lb, metric, metricOptions, models, mode, base, adjust, alpha, margin, clusterOf } = paired;
  return useMemo(
    () =>
      active && lb
        ? comparisonAnswer({
            records,
            lb,
            metric,
            metricOptions,
            models,
            mode,
            baseline: base,
            adjust,
            alpha,
            margin,
            clusterOf,
          })
        : null,
    [active, records, lb, metric, metricOptions, models, mode, base, adjust, alpha, margin, clusterOf],
  );
}
